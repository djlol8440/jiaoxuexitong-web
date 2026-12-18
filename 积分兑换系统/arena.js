'use strict';
/**
 * 学风擂台（独立模块：只读教学数据 + 通过注入的积分中心通道加分）
 *
 * 比拼口径（2026-11-05 定稿）：
 *  · 当周违纪情况 = 违纪次数 + 宿舍卫生违纪次数
 *      违纪次数   ← 导师系统「学风建设」的违纪登记（discipline.violations）+ 迟到登记（discipline.late）
 *                   + 导师手工违纪扣分（积分中心 手工调整.json 中未删除的负分，排除兑换/抽奖）
 *      宿舍卫生   ← 学风建设「宿舍卫生」检查记录（discipline.dormChecks）
 *                   记录里指定了 students 就只算这些人，没指定就按该宿舍全体成员各算一次
 *  · 胜负：违纪总次数少者胜，胜者 +5 分
 *  · 两人均为 0 次（都没违纪）→ 双赢，各 +3 分
 *  · 其他次数相同（都不是 0）→ 平局，不加分
 *
 * 分组：
 *  · 可设置「不参与名单」（config.excluded），参与名单 = 全部学生 − 排除
 *  · 每周一 0 点按「周 key」固定种子随机洗牌两两配对，一周内对阵不变
 *  · 参与人数为奇数时，剩余的那位同学再从已配对的人里随机抽一位「加赛」一场（标记 extra），不再直接轮空
 *
 * 其他：
 *  · 一周结束后（下一周首次访问或定时检查）结算；按「人」记 credited，失败可重试且绝不重复加分
 *  · 只结算「模块自己创建过记录且已结束」的周，不补算更早的周，避免一次性补加大额分数
 *  · data/arena.json 由本模块自动创建，部署时无需复制任何数据文件
 */
const fs = require('fs');
const path = require('path');

const WIN_POINTS = 5;
const BOTH_POINTS = 3;
const CACHE_MS = 60 * 1000;
const DEFAULT_RULE = '每周一随机匹配两位同学进行学风擂台，比拼当周违纪情况（违纪次数 + 宿舍卫生违纪次数，来自学风建设登记与导师扣分）：次数少者获胜 +5 分；两人都没有违纪视为双赢、各 +3 分；其他次数相同为平局不加分。';

let CTX = null;
let CACHE = { key: '', at: 0, map: new Map() };

function init(ctx) { CTX = ctx; }

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const str = (v) => String(v == null ? '' : v).trim();

function weekStart(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // 周一为一周起点
  return x;
}
function weekKey(d) { return fmt(weekStart(d)); }
function weekRange(key) {
  const [y, m, dd] = key.split('-').map(Number);
  const s = new Date(y, m - 1, dd);
  const e = new Date(y, m - 1, dd + 6);
  return { from: fmt(s), to: fmt(e) };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
/** 固定种子的洗牌：同一周刷新多少次，对阵都不变 */
function shuffled(names, seedStr) {
  let seed = hashStr(seedStr) || 1;
  const a = names.slice();
  for (let i = a.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** 把若干人两两配对；奇数时剩余者与随机一位已配对者加赛一场 */
function pairUp(list, extraSeed) {
  const pairs = [];
  for (let i = 0; i + 1 < list.length; i += 2) pairs.push({ a: list[i], b: list[i + 1] });
  let extra = '';
  if (list.length % 2 === 1 && list.length >= 3) {
    extra = list[list.length - 1];
    const others = list.slice(0, list.length - 1);
    const pick = others[hashStr(extraSeed) % others.length];
    pairs.push({ a: extra, b: pick, extra: true });
  }
  return { pairs, extra };
}

function buildPairs(key, names, excluded) {
  const ex = new Set((excluded || []).map(str));
  const pool = names.filter((n) => !ex.has(n));
  const a = shuffled(pool, 'xuefeng-arena|' + key);
  const { pairs, extra } = pairUp(a, 'xuefeng-arena-extra|' + key);
  return { pairs, bye: '', extra };
}

function dbFile() { return path.join(CTX.dataDir, 'arena.json'); }
function loadDB() {
  try {
    const j = JSON.parse(fs.readFileSync(dbFile(), 'utf8'));
    if (j && j.weeks && typeof j.weeks === 'object') {
      if (!j.config || typeof j.config !== 'object') j.config = {};
      return j;
    }
  } catch (e) { /* 首次运行 */ }
  return { weeks: {}, config: {} };
}

/** 擂台配置：比赛提示 + 胜者/双赢加分 + 不参与名单 */
function getConfig(j) {
  const c = (j && j.config) || {};
  const num = (v, d) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Number(v))) : d);
  return {
    rule: (typeof c.rule === 'string' && c.rule.trim()) ? c.rule.trim() : DEFAULT_RULE,
    winPoints: num(c.winPoints, WIN_POINTS),
    bothPoints: num(c.bothPoints, BOTH_POINTS),
    excluded: Array.isArray(c.excluded) ? c.excluded.map(str).filter(Boolean) : []
  };
}

/** 修改比赛提示 / 加分值 / 不参与名单（调用方已完成口令校验） */
function setConfig(patch) {
  const j = loadDB();
  const next = getConfig(j);
  const p = patch || {};
  if (typeof p.rule === 'string') {
    const r = p.rule.trim();
    if (r.length > 300) throw new Error('比赛提示最多 300 字');
    next.rule = r || DEFAULT_RULE;
  }
  ['winPoints', 'bothPoints'].forEach((k) => {
    if (p[k] == null || p[k] === '') return;
    const n = Number(p[k]);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('分值需在 0 ~ 100 之间');
    next[k] = Math.round(n * 10) / 10;
  });
  if (Array.isArray(p.excluded)) {
    const valid = new Set(CTX.getStudents().map((s) => str(s.name)).filter(Boolean));
    next.excluded = Array.from(new Set(p.excluded.map(str).filter((n) => valid.has(n))));
  }
  j.config = next;
  saveDB(j);
  return next;
}
function saveDB(j) {
  const f = dbFile();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  if (fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.prev'); } catch (e) { /* 备份失败不阻断 */ } }
  fs.renameSync(tmp, f);
}

function ensureWeek(j, key, names, excluded) {
  if (j.weeks[key] && Array.isArray(j.weeks[key].pairs) && j.weeks[key].pairs.length) return j.weeks[key];
  const { pairs, bye, extra } = buildPairs(key, names, excluded);
  const { from, to } = weekRange(key);
  j.weeks[key] = {
    from, to, pairs, bye, extra, credited: {},
    createdAt: new Date().toISOString(), settledAt: ''
  };
  saveDB(j);
  return j.weeks[key];
}

function readJSON(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

/**
 * 统计某段时间内每名学生的违纪次数。
 * 数据源：教学数据_导师.json（violations / late / dorms / dormChecks）+ 积分中心 手工调整.json（导师负分）
 * 只读，不写任何文件；两个源都读不到时抛错，避免把「文件缺失」误判成全员 0 次双赢。
 */
function computeWeek(names, from, to, force) {
  const ck = from + '|' + to;
  if (!force && CACHE.key === ck && Date.now() - CACHE.at < CACHE_MS) return CACHE.map;

  const mentor = CTX.mentorFile ? readJSON(CTX.mentorFile) : null;
  const manual = CTX.manualFile ? readJSON(CTX.manualFile) : null;
  if (!mentor && !manual) throw new Error('读不到导师数据/手工调整数据');

  const disc = (mentor && mentor.discipline) || {};
  const violations = Array.isArray(disc.violations) ? disc.violations : [];
  const late = disc.late && typeof disc.late === 'object' ? disc.late : {};
  const dorms = Array.isArray(disc.dorms) ? disc.dorms : [];
  const checks = Array.isArray(disc.dormChecks) ? disc.dormChecks : [];
  const records = (manual && Array.isArray(manual.records)) ? manual.records : [];

  const inRange = (d) => {
    const s = str(d).slice(0, 10);
    return !!s && s >= from && s <= to;
  };
  const map = new Map();
  names.forEach((n) => map.set(n, { count: 0, dorm: 0, total: 0, items: [] }));
  const rowOf = (n) => map.get(str(n));

  // 1) 违纪登记
  violations.forEach((v) => {
    if (!v || !v.student || !inRange(v.date)) return;
    const r = rowOf(v.student);
    if (!r) return;
    r.count++;
    r.items.push('违纪·' + str(v.type || v.content || '违纪'));
  });

  // 2) 迟到登记（late[name][date] = ['早读','上午']）
  Object.keys(late).forEach((name) => {
    const r = rowOf(name);
    if (!r) return;
    const days = late[name] || {};
    Object.keys(days).forEach((d) => {
      if (!inRange(d)) return;
      const arr = days[d];
      r.count += Array.isArray(arr) ? Math.max(arr.length, 1) : 1;
      r.items.push('迟到·' + str(d));
    });
  });

  // 3) 宿舍卫生违纪（dormChecks：指定了学生算指定的人，否则算整间宿舍）
  const dormById = new Map();
  dorms.forEach((d) => {
    if (!d) return;
    if (d.id) dormById.set(str(d.id), d);
    if (d.no) dormById.set('no:' + str(d.no), d);
  });
  checks.forEach((c) => {
    if (!c || !inRange(c.date)) return;
    const picked = (c.students || []).map(str).filter(Boolean);
    let targets = picked;
    if (!targets.length) {
      const d = dormById.get(str(c.dormId)) || dormById.get('no:' + str(c.dormNo));
      targets = d ? (d.members || []).map(str).filter(Boolean) : [];
    }
    targets.forEach((n) => {
      const r = rowOf(n);
      if (!r) return;
      r.dorm++;
      r.items.push('宿舍·' + str(c.content || '宿舍卫生'));
    });
  });

  // 4) 导师手工违纪扣分（排除已删除，以及兑换 / 抽奖 / 竞猜 / 夺宝等「消费扣分」）
  //    ⚠ 竞猜与夺宝的扣分也是负数，但属于玩法消耗，不能算违纪
  const SYSTEM_BY = new Set(['积分抽奖', '积分兑换', '每日竞猜', '积分夺宝', '兑换系统', '系统']);
  records.forEach((m) => {
    if (!m || m.deleted) return;
    if (!inRange(m.date)) return;
    const pts = Number(m.points) || 0;
    if (pts >= 0) return;
    const reason = str(m.reason);
    const note = str(m.note);
    const by = str(m.by);
    if (SYSTEM_BY.has(by)) return;
    if (/兑换|抽奖|竞猜|夺宝|退回|退款|瓜分/.test(reason)) return;
    if (/^rw_|^quiz|^treasure/.test(note)) return;
    const r = rowOf(m.student);
    if (!r) return;
    r.count++;
    r.items.push('扣分·' + (reason || '违纪'));
  });

  map.forEach((v) => {
    v.total = v.count + v.dorm;
    v.items = v.items.slice(0, 3);
  });
  CACHE = { key: ck, at: Date.now(), map };
  return map;
}

/** 判定：都没违纪=双赢；次数少者胜；其他次数相同=平局。返回 'a' / 'b' / 'both' / '' */
function judge(A, B) {
  if (A.total === 0 && B.total === 0) return 'both';
  if (A.total !== B.total) return A.total < B.total ? 'a' : 'b';
  return '';
}
const ZERO = () => ({ count: 0, dorm: 0, total: 0, items: [] });

/**
 * 结算一个周：统计次数 → 判定 → 按需加分（胜者 / 双赢）。
 * opts.applyPoints === false 时只出结果、不写积分（settleMode='result-only'）。
 * opts.winPoints / opts.bothPoints 可临时覆盖配置里的分值。
 */
async function settleWeek(j, key, opts) {
  const o = opts || {};
  const w = j.weeks[key];
  if (!w) throw new Error('该周没有对阵记录');
  if (w.settledAt) {
    return { week: key, already: true, settledAt: w.settledAt, results: w.results || [] };
  }

  const cfg = getConfig(j);
  const winPts = Number.isFinite(Number(o.winPoints)) ? Number(o.winPoints) : cfg.winPoints;
  const bothPts = Number.isFinite(Number(o.bothPoints)) ? Number(o.bothPoints) : cfg.bothPoints;
  const applyPoints = o.applyPoints !== false;

  // 已删除（隐藏）学生不再计入对局与结算
  const alive = new Set(CTX.getStudents().map((x) => str(x.name)).filter(Boolean));
  const pairs = (w.pairs || []).filter((p) => alive.has(p.a) && alive.has(p.b));
  const scores = computeWeek(pairs.flatMap((p) => [p.a, p.b]), w.from, w.to, true);
  w.results = pairs.map((p) => {
    const A = scores.get(p.a) || ZERO(), B = scores.get(p.b) || ZERO();
    const side = judge(A, B);
    return {
      a: p.a, b: p.b, extra: !!p.extra,
      countA: A.count, countB: B.count,
      dormA: A.dorm, dormB: B.dorm,
      totalA: A.total, totalB: B.total,
      winner: side
    };
  });
  w.credited = w.credited || {};
  w.pointsUsed = { winPoints: winPts, bothPoints: bothPts, applyPoints };
  saveDB(j);

  if (!applyPoints) {
    w.settledAt = new Date().toISOString();
    w.settleMode = 'result-only';
    saveDB(j);
    return { week: key, applied: 0, applyPoints: false, results: w.results };
  }

  let applied = 0;
  for (const r of w.results) {
    if (!r.winner) continue;                       // 其他平局不加分
    const mk = r.a + '|' + r.b;
    let done = w.credited[mk];
    if (!done || typeof done !== 'object' || Array.isArray(done)) { done = {}; w.credited[mk] = done; }
    const both = r.winner === 'both';
    const winners = both ? [['a', r.a], ['b', r.b]] : [[r.winner, r.winner === 'a' ? r.a : r.b]];
    for (const [side, name] of winners) {
      if (done[side]) continue;                    // 这个人已加过，绝不重复
      try {
        const rec = await CTX.centerAdjust(
          name, both ? bothPts : winPts,
          (both ? '学风擂台双赢（' : '学风擂台获胜（') + key + ' 周）',
          'arena:' + key, '学风擂台'
        );
        done[side] = (rec && rec.id) || true;
        applied++;
        saveDB(j);
      } catch (e) {
        throw new Error('积分中心加分失败：' + e.message + '（已加过的人不会重复加，可重试）');
      }
    }
  }
  w.settledAt = new Date().toISOString();
  w.settleMode = 'with-points';
  saveDB(j);
  return { week: key, applied, applyPoints: true, points: { winPoints: winPts, bothPoints: bothPts }, results: w.results };
}

/**
 * 重新随机分组（口令校验后由接口调用）：真随机洗牌，覆盖指定周的 pairs。
 * 已结算的周不允许改；未结算周的 credited 保留不动，避免任何重复加分风险。
 */
async function reshuffle(req) {
  if (!CTX) throw new Error('擂台模块未初始化');
  const names = CTX.getStudents().map((s) => str(s.name)).filter(Boolean);
  if (names.length < 2) throw new Error('学生名单不足，无法分组');
  const j = loadDB();
  const cfg = getConfig(j);
  const ex = new Set(cfg.excluded);
  const pool = names.filter((n) => !ex.has(n));
  if (pool.length < 2) throw new Error('参与擂台的学生不足 2 人');

  const cur = weekKey(new Date());
  const want = str(req && req.week);
  const key = want === 'last'
    ? weekKey(new Date(Date.now() - 7 * 864e5))
    : (/^\d{4}-\d{2}-\d{2}$/.test(want) ? want : cur);

  const w = ensureWeek(j, key, names, cfg.excluded);
  if (w.settledAt) throw new Error('该周已结算，不能再重新分组');

  const a = pool.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const k = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[k]; a[k] = t;
  }
  const { pairs, extra } = pairUp(a, 'xuefeng-arena-extra|' + key + '|' + Date.now());
  w.pairs = pairs;
  w.bye = '';
  w.extra = extra;
  w.shuffledAt = new Date().toISOString();
  w.results = [];                  // 分组变了，之前的临时结果作废
  saveDB(j);
  return { week: key, pairs: pairs.length, extra, shuffledAt: w.shuffledAt, excluded: cfg.excluded };
}

/**
 * 手动结算（口令校验后由接口调用）。
 * req.week: 'current' 结算本周 / 'YYYY-MM-DD' 指定周 / 缺省=最近一个未结算的已结束周
 */
async function settleNow(req) {
  if (!CTX) throw new Error('擂台模块未初始化');
  const names = CTX.getStudents().map((s) => str(s.name)).filter(Boolean);
  if (names.length < 2) throw new Error('学生名单不足，无法结算');
  const j = loadDB();
  const cfg = getConfig(j);
  const now = new Date();
  const cur = weekKey(now);
  ensureWeek(j, cur, names, cfg.excluded);

  let key = '';
  const want = str(req && req.week);
  if (want === 'current') key = cur;
  else if (/^\d{4}-\d{2}-\d{2}$/.test(want)) key = want;
  else {
    const pending = Object.keys(j.weeks).filter((k) => k < cur && !j.weeks[k].settledAt).sort();
    if (pending.length) key = pending[pending.length - 1];
    else {
      const done = Object.keys(j.weeks).filter((k) => k < cur).sort();
      key = done.length ? done[done.length - 1] : weekKey(new Date(now.getTime() - 7 * 864e5));
    }
  }
  if (!j.weeks[key]) ensureWeek(j, key, names, cfg.excluded);
  return settleWeek(j, key, req);
}

/** 定时 / 访问时调用：确保本周对阵存在，最多补结算最近一个已结束的周 */
async function ensureSettlement() {
  if (!CTX) return;
  const names = CTX.getStudents().map((s) => str(s.name)).filter(Boolean);
  if (names.length < 2) return;
  const j = loadDB();
  const cfg = getConfig(j);
  const cur = weekKey(new Date());
  ensureWeek(j, cur, names, cfg.excluded);
  const pending = Object.keys(j.weeks).filter((k) => k < cur && !j.weeks[k].settledAt).sort();
  if (!pending.length) return;
  await settleWeek(j, pending[pending.length - 1]);
}

/** 页面数据：本周对阵与实时违纪次数 + 最近一个已结算周的结果 */
async function getArena() {
  if (!CTX) throw new Error('擂台模块未初始化');
  const names = CTX.getStudents().map((s) => str(s.name)).filter(Boolean);
  const now = new Date();
  const cur = weekKey(now);
  const j = loadDB();
  const cfg = getConfig(j);
  const w = ensureWeek(j, cur, names, cfg.excluded);
  const today = fmt(now);
  const to = today > w.to ? w.to : today;
  let scores = new Map();
  let live = true;
  try { scores = computeWeek(names, w.from, to, false); } catch (e) { live = false; }

  const week = {
    key: cur, from: w.from, to: w.to, live,
    bye: w.bye || '', extra: w.extra || '',
    pairs: w.pairs.filter((p) => names.indexOf(p.a) >= 0 && names.indexOf(p.b) >= 0).map((p) => {
      const A = scores.get(p.a) || ZERO(), B = scores.get(p.b) || ZERO();
      return {
        a: p.a, b: p.b, extra: !!p.extra,
        countA: A.count, countB: B.count,
        dormA: A.dorm, dormB: B.dorm,
        totalA: A.total, totalB: B.total,
        lead: judge(A, B)
      };
    })
  };
  const doneKeys = Object.keys(j.weeks).filter((k) => j.weeks[k].settledAt).sort();
  const lastKey = doneKeys[doneKeys.length - 1];
  const last = lastKey
    ? { key: lastKey, from: j.weeks[lastKey].from, to: j.weeks[lastKey].to,
        results: j.weeks[lastKey].results || [], settledAt: j.weeks[lastKey].settledAt,
        settleMode: j.weeks[lastKey].settleMode || '', pointsUsed: j.weeks[lastKey].pointsUsed || null }
    : null;

  return {
    points: cfg.winPoints, bothPoints: cfg.bothPoints,
    week, last, config: cfg,
    students: names,
    other: 'building',
    rule: cfg.rule,
    currentKey: cur
  };
}

module.exports = {
  init, getArena, ensureSettlement, settleNow, reshuffle, setConfig, getConfig,
  computeWeek, judge,
  WIN_POINTS, BOTH_POINTS
};
