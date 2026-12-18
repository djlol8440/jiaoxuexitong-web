'use strict';
/**
 * 学生积分获取与兑换系统 · 局域网服务端
 * 纯 Node.js 实现，无第三方依赖，数据保存在 data/db.json
 *
 * 启动：node server.js  （默认 3000 端口，监听 0.0.0.0，局域网内可访问）
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { buildSeed, UPGRADE } = require('./seed');
const ARENA = require('./arena');
const QUIZ = require('./quiz');
const TREASURE = require('./treasure');
const QST = require('./quest');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

// ---------------------------------------------------------------------------
// 时间工具
// ---------------------------------------------------------------------------
function dateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function monthKey(d = new Date()) {
  return dateKey(d).slice(0, 7);
}
function weekKey(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
function periodKey(type, d = new Date()) {
  if (type === 'day') return dateKey(d);
  if (type === 'week') return weekKey(d);
  if (type === 'month') return monthKey(d);
  return '';
}

/**
 * 兑换后必须保留的最低分（= 重置时发放的底分 100，这部分不能用于兑换）。
 * 例：余额 130 可兑 30 分以内的奖品，兑完仍剩 100；余额 100 时任何兑换都不可用。
 */
const EXCHANGE_MIN = 100;

/** 默认对外访问地址（教师端可改；仅用于启动窗口与说明展示） */
const DEFAULT_DOMAIN = '192.168.110.120';

/* ==================== 加分项 / 扣分说明（积分墙展示，后台可改） ==================== */
/** 说明条目：{ g:'【分组】' } 为分组标题；{ t:'文案', p:分值 } 为条目（p 可为空） */
const DEFAULT_GUIDE = {
  add: {
    title: '加分项说明',
    intro: '积分来自日常表现、学业进步、奖项与家校共育等，由系统自动结算或老师登记。',
    items: [
      { g: '【日常表现 · 系统自动结算】' },
      { t: '当天无违纪', p: 2 },
      { t: '宿舍卫生达标', p: 2 },
      { g: '【学业与课堂】' },
      { t: '作业优秀', p: 1 },
      { t: '考试、阶段测试进步20%', p: 6 },
      { t: '主动找老师答疑', p: 2 },
      { t: '课堂主动举手、小组互动', p: 2 },
      { t: '课堂笔记（老师反馈）', p: 2 },
      { g: '【品格与班级服务】' },
      { t: '好人好事、拾金不昧', p: 3 },
      { t: '值日、劳动积极', p: 3 },
      { t: '参与班级活动与组织服务', p: 3 },
      { t: '主动打扫教室卫生、整理课桌', p: 5 },
      { t: '帮助同学答疑互助', p: 2 },
      { t: '坚持一周早操跟跑', p: 2 },
      { g: '【奖项与家校共育】' },
      { t: '获得各类奖项（校级 / 年级 / 学科竞赛等）', p: 20 },
      { t: '家长反馈孩子在家自律、有进步', p: 30 },
      { t: '与导师深度沟通', p: 10 }
    ]
  },
  deduct: {
    title: '扣分说明',
    intro: '以下行为会扣分；对记录有异议，请在 24 小时内向班主任提出复核。',
    items: [
      { g: '【考勤】' },
      { t: '早读、上午迟到', p: -2 },
      { t: '晚修迟到', p: -1 },
      { t: '上课睡觉', p: -5 },
      { t: '旷课、无故缺课', p: -30 },
      { g: '【纪律】' },
      { t: '其他违纪', p: -3 },
      { t: '巡堂发现问题', p: -1 },
      { t: '扰乱宿舍秩序、同学冲突', p: -20 },
      { t: '私自玩手机', p: -100 },
      { t: '打架斗殴', p: -100 },
      { t: '谈恋爱', p: -100 },
      { g: '【作业与学习】' },
      { t: '作业未交', p: -3 },
      { t: '作业质量较差', p: -1 },
      { t: '抄袭作业', p: -5 },
      { t: '背诵任务未完成', p: -10 },
      { t: '个人任务清单未完成', p: -20 },
      { g: '【宿舍与卫生】' },
      { t: '宿舍内务被通报批评', p: -20 },
      { t: '卫生检查不合格', p: -10 },
      { t: '损坏公物（另需照价赔偿）', p: -20 },
      { g: '【诚信】' },
      { t: '撒谎、隐瞒违纪事实', p: -20 }
    ]
  }
};

/* 说明文案是唯一标准：教师端加减分预设由它派生，绝不写回 db.config（历史数据零改动）。
 * 需要保留的限额规则按清单文案精确指定，避免旧预设里的单日/每周上限失效。 */
const GUIDE_PRESET_RULES = {
  '主动找老师答疑': { exemptCap: true, dailyCap: 20 },
  '与导师深度沟通': { exemptCap: true, weeklyTimes: 2 },
  '帮助同学答疑互助': { dailyCap: 10 }
};
/* 系统自动结算 / 学科作业评价会自行计分，教师端只展示、不可手选，避免重复计分 */
const GUIDE_AUTO_ITEMS = new Set([
  '当天无违纪', '宿舍卫生达标', '作业优秀', '作业未交', '作业质量较差'
]);

function guidePresets() {
  const build = (block, prefix) => {
    const out = [];
    let n = 0, cat = '';
    for (const it of block.items || []) {
      if (it.g) { cat = String(it.g).replace(/^【|】$/g, ''); continue; }
      const points = Number(it.p) || 0;
      if (!it.t || !points) continue;
      n++;
      const row = {
        id: prefix + n, name: it.t, points,
        cat: cat || '积分说明', auto: GUIDE_AUTO_ITEMS.has(it.t)
      };
      Object.assign(row, GUIDE_PRESET_RULES[it.t] || {});
      out.push(row);
    }
    return out;
  };
  return { add: build(DEFAULT_GUIDE.add, 'ga'), deduct: build(DEFAULT_GUIDE.deduct, 'gd') };
}

/** 把结构化条目转成后台编辑用的多行文本 */
function guideToText(block) {
  if (!block) return '';
  const lines = [];
  if (block.intro) lines.push(block.intro);
  (block.items || []).forEach((it) => {
    if (!it) return;
    if (it.g) { lines.push(it.g); return; }
    const p = Number(it.p);
    lines.push(String(it.t || '') + (Number.isFinite(p) && p !== 0 ? ' ' + (p > 0 ? '+' : '') + p : ''));
  });
  return lines.join('\n');
}

/** 把后台文本解析回结构化条目；首段（不含分组、不带分值）视为导语 */
function parseGuideText(text, title) {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  let intro = '';
  lines.forEach((line, i) => {
    if (/^【.*】$/.test(line) || /^##\s*/.test(line)) {
      items.push({ g: line.replace(/^##\s*/, '【') + (/】$/.test(line) ? '' : '】') });
      return;
    }
    const m = line.match(/([+-]?\d+(?:\.\d+)?)\s*$/);
    if (m) {
      const p = Number(m[1]);
      const t = line.slice(0, m.index).replace(/[：:，,、\s]+$/, '').trim();
      if (t) { items.push({ t, p }); return; }
    }
    if (i === 0 && !items.length) { intro = line; return; }
    items.push({ t: line });
  });
  return { title: title || '', intro, items };
}

/** 补齐 / 迁移说明文案（缺字段补默认，已有内容一律不动） */
function ensureGuide() {
  let changed = false;
  if (!db.meta.guide || typeof db.meta.guide !== 'object') { db.meta.guide = {}; changed = true; }
  ['add', 'deduct'].forEach((k) => {
    const cur = db.meta.guide[k];
    if (!cur || typeof cur !== 'object' || !Array.isArray(cur.items) || !cur.items.length) {
      db.meta.guide[k] = JSON.parse(JSON.stringify(DEFAULT_GUIDE[k]));
      changed = true;
    } else {
      if (!cur.title) { cur.title = DEFAULT_GUIDE[k].title; changed = true; }
      if (typeof cur.intro !== 'string') { cur.intro = DEFAULT_GUIDE[k].intro; changed = true; }
    }
  });
  if (changed) save();
}

function shiftDayKey(key, delta) {
  const d = new Date(key + 'T00:00:00');
  d.setDate(d.getDate() + delta);
  return dateKey(d);
}

// ---------------------------------------------------------------------------
// 数据层
// ---------------------------------------------------------------------------
let db = null;
let saveTimer = null;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function saveNow() {
  ensureDataDir();
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

function save() {
  // 每次写操作推进数据版本号，各端用它判断自己看到的快照是否过期
  db.meta.rev = (db.meta.rev || 0) + 1;
  db.meta.updatedAt = new Date().toISOString();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { saveNow(); } catch (e) { console.error('数据保存失败：', e.message); }
  }, 120);
}

function loadDB() {
  ensureDataDir();
  if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } else {
    db = buildSeed();
    saveNow();
  }
  if (typeof db.meta.rev !== 'number') db.meta.rev = 0;
  if (!db.meta.updatedAt) db.meta.updatedAt = new Date().toISOString();
  ensureCurrentPeriod();
  migrateDB();
  ensureGuide();
}

/**
 * 旧数据升级：只做「缺什么补什么」，不动任何已有积分与记录
 *   1. 纪律奖励配置补齐新字段（周日跳过、连续无违纪奖励）
 *   2. 加分 / 扣分预设、兑换目录按 id 增量补齐（老师改过的条目保持原样）
 *   3. 每名学生补齐纪律结算游标与连续天数
 */
function migrateDB() {
  let changed = false;
  if (!db.config) { db.config = {}; changed = true; }

  const c = db.config.discipline || {};
  const st = c.streak || {};
  const next = {
    enabled: c.enabled !== false,
    points: clampInt(c.points, 0, 100, 10),
    skipSunday: c.skipSunday !== false,
    streak: {
      enabled: st.enabled !== false,
      every: clampInt(st.every, 1, 60, STREAK_DEFAULTS.every),
      firstBonus: clampInt(st.firstBonus, 0, 200, STREAK_DEFAULTS.firstBonus),
      bonus: clampInt(st.bonus, 0, 200, STREAK_DEFAULTS.bonus),
      cap: clampInt(st.cap, 0, 200, STREAK_DEFAULTS.cap)
    }
  };
  if (JSON.stringify(c) !== JSON.stringify(next)) { db.config.discipline = next; changed = true; }

  const upsert = (list, items, tag) => {
    let added = 0;
    for (const item of items) {
      if (list.some((x) => x.id === item.id)) continue;
      list.push({ ...item });
      added++;
    }
    if (added) console.log(`[升级] 新增 ${added} 条${tag}`);
    return added;
  };
  /** 兑换项按「排在谁后面」插入，保证大屏顺序好看 */
  const CATALOG_AFTER = { rw_smallclass: 'rw_outing', rw_tablet: 'rw_smallclass' };
  const upsertCatalog = (list, items) => {
    let added = 0;
    for (const item of items) {
      if (list.some((x) => x.id === item.id)) continue;
      const anchorId = CATALOG_AFTER[item.id];
      const at = anchorId ? list.findIndex((x) => x.id === anchorId) : -1;
      if (at >= 0) list.splice(at + 1, 0, { ...item });
      else list.push({ ...item });
      added++;
    }
    if (added) console.log(`[升级] 新增 ${added} 条兑换项`);
    return added;
  };
  if (!Array.isArray(db.config.addPresets)) db.config.addPresets = [];
  if (!Array.isArray(db.config.deductPresets)) db.config.deductPresets = [];
  if (!Array.isArray(db.catalog)) db.catalog = [];
  const added = upsert(db.config.addPresets, UPGRADE.addPresets, '加分项')
    + upsert(db.config.deductPresets, UPGRADE.deductPresets, '扣分项')
    + upsertCatalog(db.catalog, UPGRADE.catalog);
  if (added) changed = true;

  if (!db.meta.disciplineSettledDay) {
    db.meta.disciplineSettledDay = shiftDayKey(dateKey(), -1);
    changed = true;
  }
  for (const s of db.students || []) {
    if (!s.discipline || typeof s.discipline !== 'object') {
      s.discipline = { lastDay: db.meta.disciplineSettledDay, streak: 0 };
      changed = true;
    } else if (!s.discipline.lastDay || !Number.isFinite(s.discipline.streak)) {
      s.discipline.lastDay = s.discipline.lastDay || db.meta.disciplineSettledDay;
      s.discipline.streak = Number.isFinite(s.discipline.streak) ? s.discipline.streak : 0;
      changed = true;
    }
  }

  if (changed) {
    db.meta.rev = (db.meta.rev || 0) + 1;
    db.meta.updatedAt = new Date().toISOString();
    try { saveNow(); } catch (e) { console.error('升级保存失败：', e.message); }
  }
}

/** 只记录当前自然月（用于按月统计）；基础分不再每月重置，积分永久累计 */
function ensureCurrentPeriod() {
  const mk = monthKey();
  if (!db.meta.periodMonth) { db.meta.periodMonth = mk; return; }
  if (db.meta.periodMonth === mk) return;
  db.meta.periodMonth = mk;
}

// ---------------------------------------------------------------------------
// 业务：纪律奖励
//   ① 当天没有「违纪扣分」（type=deduct，不含兑换扣分）→ 次日自动 +10，周日不发
//   ② 连续无违纪：第 7 天 +30，之后每满 7 天（14 / 21 / 28…）+50，单次上限 50
//   ③ 只要出现一次违纪扣分，连续天数清零，重新从第 1 天算起
// ---------------------------------------------------------------------------
const STREAK_DEFAULTS = { enabled: true, every: 7, firstBonus: 30, bonus: 50, cap: 50 };

function clampInt(v, min, max, dflt) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

/** 学生端密码是否启用：db.meta.pwdDisabled = true 时全部免验证（默认启用，可随时开关） */
function pwdRequired() {
  return !(db && db.meta && db.meta.pwdDisabled === true);
}

function disciplineConfig() {
  const c = (db.config && db.config.discipline) || {};
  const st = c.streak || {};
  return {
    enabled: c.enabled !== false,
    points: clampInt(c.points, 0, 100, 10),
    skipSunday: c.skipSunday !== false,
    streak: {
      enabled: st.enabled !== false,
      every: clampInt(st.every, 1, 60, STREAK_DEFAULTS.every),
      firstBonus: clampInt(st.firstBonus, 0, 200, STREAK_DEFAULTS.firstBonus),
      bonus: clampInt(st.bonus, 0, 200, STREAK_DEFAULTS.bonus),
      cap: clampInt(st.cap, 0, 200, STREAK_DEFAULTS.cap)
    }
  };
}

function isSunday(day) {
  return new Date(day + 'T00:00:00').getDay() === 0;
}

/** 每名学生自己的结算游标（lastDay）与连续无违纪天数（streak） */
function ensureStudentStreak(s) {
  if (!s.discipline || typeof s.discipline !== 'object') s.discipline = {};
  if (!s.discipline.lastDay) {
    s.discipline.lastDay = db.meta.disciplineSettledDay || shiftDayKey(dateKey(), -1);
  }
  if (!Number.isFinite(s.discipline.streak)) s.discipline.streak = 0;
  return s.discipline;
}

function awardDiscipline(s, points, reason, at) {
  s.bonus += points;
  db.logs.unshift({
    id: uid('l'), studentId: s.id, type: 'add', points,
    reason, category: '纪律奖励', kind: 'discipline', exempt: true,
    operator: '系统', createdAt: at
  });
}

/** 结算某一天：无违纪扣分 → 日常分 + 连续里程碑分；有违纪扣分 → 连续天数清零 */
function settleDisciplineDay(day) {
  if (!db) return 0;
  const cfg = disciplineConfig();
  const st = cfg.streak;
  const sunday = isSunday(day);
  const at = new Date(day + 'T21:00:00').toISOString();
  let n = 0;

  for (const s of db.students) {
    if (dateKey(new Date(s.createdAt || Date.now())) > day) continue; // 当天之后才入班，不参与
    const d = ensureStudentStreak(s);
    if (d.lastDay >= day) continue; // 这一天已经结算过，避免重复加分

    const bad = db.logs.some((l) =>
      l.studentId === s.id && l.type === 'deduct' && dateKey(new Date(l.createdAt)) === day);

    if (bad) {
      d.streak = 0;
      d.lastDay = day;
      continue;
    }

    d.streak += 1;
    let got = false;

    // ① 当天无违纪 → 次日 +10（周日不发）
    if (cfg.enabled && cfg.points > 0 && !(cfg.skipSunday && sunday)) {
      awardDiscipline(s, cfg.points, `${day} 全天无违纪扣分，自动奖励 ${cfg.points} 分`, at);
      got = true;
    }

    // ② 连续无违纪里程碑：第 7 / 14 / 21 天…
    if (st.enabled && st.every > 0 && d.streak % st.every === 0) {
      let pts = d.streak === st.every ? st.firstBonus : st.bonus;
      if (st.cap > 0) pts = Math.min(pts, st.cap);
      if (pts > 0) {
        awardDiscipline(s, pts,
          `连续 ${d.streak} 天无违纪扣分，奖励 ${pts} 分（连续奖励上限 ${st.cap} 分）`, at);
        got = true;
      }
    }

    d.lastDay = day;
    if (got) n++;
  }
  return n;
}

/** 把「上次结算日」到今天之间已经结束的日期补结算（幂等，多次调用不会重复加分） */
function ensureDisciplineBonus() {
  if (!db) return 0;
  const today = dateKey();
  if (!db.meta.disciplineSettledDay) {
    db.meta.disciplineSettledDay = shiftDayKey(today, -1);
    return 0;
  }
  const yesterday = shiftDayKey(today, -1);
  let n = 0, guard = 0;
  while (db.meta.disciplineSettledDay < yesterday && guard++ < 60) {
    const day = shiftDayKey(db.meta.disciplineSettledDay, 1);
    n += settleDisciplineDay(day);
    db.meta.disciplineSettledDay = day;
  }
  if (n) {
    db.meta.rev = (db.meta.rev || 0) + 1;
    saveNow();
    broadcast('adjust', { system: 'discipline', count: n });
  }
  return n;
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------
/* ================= 擂台 · 心算对决（双人键盘 PK） =================
 * 每位选手消耗 2 分参与，先答对 5 题者获胜并获得 4 分；仅在开放时段可开局。
 * 数据存 data/math.json：config + matches[]（积分变动全部走积分中心手工通道）。
 */
const MATH_FILE = path.join(DATA_DIR, 'math.json');
const MATH_DEFAULTS = {
  cost: 2,
  reward: 4,
  winTarget: 5,
  enabled: true,
  windows: [
    { start: '07:30', end: '07:55' },
    { start: '12:00', end: '13:00' },
    { start: '18:00', end: '18:55' },
    { start: '20:45', end: '20:55' }
  ]
};
function mathNormCfg(c) {
  const o = Object.assign({}, MATH_DEFAULTS, c || {});
  const wins = arr => Array.isArray(wins) ? wins : MATH_DEFAULTS.windows;
  o.windows = (o.windows || []).map(w => ({
    start: String((w && w.start) || '').slice(0, 5),
    end: String((w && w.end) || '').slice(0, 5)
  })).filter(w => /^\d{2}:\d{2}$/.test(w.start) && /^\d{2}:\d{2}$/.test(w.end));
  if (!o.windows.length) o.windows = MATH_DEFAULTS.windows.map(w => Object.assign({}, w));
  o.cost = Math.max(1, Math.round(Number(o.cost) || MATH_DEFAULTS.cost));
  o.reward = Math.max(1, Math.round(Number(o.reward) || MATH_DEFAULTS.reward));
  o.winTarget = Math.max(1, Math.min(50, Math.round(Number(o.winTarget) || MATH_DEFAULTS.winTarget)));
  return o;
}
/* 后台保存心算对决设置：参与分 / 奖励 / 获胜题数 / 开放时段 / 开关 */
function mathSaveConfig(body) {
  const j = mathLoad();
  const cur = j.config;
  const b = body || {};
  const out = {
    cost: cur.cost,
    reward: cur.reward,
    winTarget: cur.winTarget,
    enabled: cur.enabled,
    windows: cur.windows.map((w) => ({ start: w.start, end: w.end }))
  };
  if (b.cost != null && b.cost !== '') {
    const v = Math.round(Number(b.cost));
    if (!Number.isFinite(v) || v < 1) throw new Error('参与消耗必须是 ≥1 的整数');
    if (v > 10000) throw new Error('参与消耗过大（最多 10000 分）');
    out.cost = v;
  }
  if (b.reward != null && b.reward !== '') {
    const v = Math.round(Number(b.reward));
    if (!Number.isFinite(v) || v < 1) throw new Error('获胜奖励必须是 ≥1 的整数');
    if (v > 10000) throw new Error('获胜奖励过大（最多 10000 分）');
    out.reward = v;
  }
  if (b.winTarget != null && b.winTarget !== '') {
    const v = Math.round(Number(b.winTarget));
    if (!Number.isFinite(v) || v < 1 || v > 50) throw new Error('获胜条件（先答对几题）需在 1~50 之间');
    out.winTarget = v;
  }
  if (b.enabled != null) out.enabled = !!b.enabled;
  if (Array.isArray(b.windows)) {
    const wins = [];
    for (const w of b.windows) {
      const s = String((w && w.start) || '').slice(0, 5);
      const e = String((w && w.end) || '').slice(0, 5);
      if (!/^\d{2}:\d{2}$/.test(s) || !/^\d{2}:\d{2}$/.test(e)) throw new Error('开放时段格式应为 HH:MM');
      const sm = mathMinutes(s), em = mathMinutes(e);
      if (sm < 0 || em < 0 || sm >= 24 * 60 || em > 24 * 60) throw new Error('开放时段超出范围');
      if (sm >= em) throw new Error('每个时段的结束时间必须晚于开始时间（' + s + '–' + e + '）');
      if (!wins.some((x) => x.start === s && x.end === e)) wins.push({ start: s, end: e });
    }
    if (!wins.length) throw new Error('至少保留一个开放时段');
    wins.sort((a, c) => mathMinutes(a.start) - mathMinutes(c.start));
    out.windows = wins;
  }
  j.config = mathNormCfg(out);
  mathSave(j);
  return mathInfoFrom(j);
}
function mathLoad() {
  try {
    const j = JSON.parse(fs.readFileSync(MATH_FILE, 'utf8'));
    if (j && typeof j === 'object') {
      return { config: mathNormCfg(j.config), matches: Array.isArray(j.matches) ? j.matches : [] };
    }
  } catch (e) { /* 首次运行 */ }
  return { config: mathNormCfg(null), matches: [] };
}
function mathSave(j) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = MATH_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  fs.renameSync(tmp, MATH_FILE);
}
const MATH_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function mathMinutes(t) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}
function mathWindowAt(cfg, now) {
  const d = now || new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  const wins = cfg.windows;
  for (let i = 0; i < wins.length; i++) {
    const a = mathMinutes(wins[i].start), b = mathMinutes(wins[i].end);
    if (mins >= a && mins <= b) {
      return { open: true, current: wins[i], next: null, nowMin: mins };
    }
  }
  // 找下一个时段（今天靠后的，或明天的第一个）
  let next = null;
  for (const w of wins.slice().sort((x, y) => mathMinutes(x.start) - mathMinutes(y.start))) {
    if (mathMinutes(w.start) > mins) { next = { start: w.start, end: w.end, today: true }; break; }
  }
  if (!next) {
    const w = wins.slice().sort((x, y) => mathMinutes(x.start) - mathMinutes(y.start))[0];
    next = { start: w.start, end: w.end, today: false };
  }
  return { open: false, current: null, next, nowMin: mins };
}
function mathInfo() { return mathInfoFrom(mathLoad()); }
function mathInfoFrom(j) {
  const c = j.config;
  const now = new Date();
  const w = mathWindowAt(c, now);
  const recent = j.matches.filter(m => m && m.status === 'done').slice(-12).reverse()
    .map(m => ({ id: m.id, p1: m.p1, p2: m.p2, winner: m.winner, winnerName: m.winnerName, cost: m.cost, reward: m.reward, winTarget: m.winTarget, finishedAt: m.finishedAt }));
  return {
    config: { cost: c.cost, reward: c.reward, winTarget: c.winTarget, enabled: c.enabled, windows: c.windows },
    open: !!c.enabled && w.open,
    current: w.current,
    next: w.next,
    serverNow: now.toISOString(),
    serverMinutes: w.nowMin,
    weekday: MATH_WEEK[now.getDay()],
    recent
  };
}
async function mathStart(body) {
  const j = mathLoad();
  const c = j.config;
  if (!c.enabled) return { ok: false, error: '心算对决暂未开放' };
  const w = mathWindowAt(c, new Date());
  if (!w.open) {
    const nx = w.next ? (w.next.today ? '今天 ' : '明天 ') + w.next.start + '–' + w.next.end : '';
    return { ok: false, error: '不在开放时间' + (nx ? '，下一场：' + nx : '') };
  }
  const p1 = String((body && body.p1) || '').trim();
  const p2 = String((body && body.p2) || '').trim();
  if (!p1 || !p2) return { ok: false, error: '请选择两位参赛学生' };
  if (p1 === p2) return { ok: false, error: '两位选手不能是同一人' };
  const s1 = db.students.find(s => !s.hidden && s.name === p1);
  const s2 = db.students.find(s => !s.hidden && s.name === p2);
  if (!s1 || !s2) return { ok: false, error: '学生不存在或已删除' };

  let scores = null;
  try { scores = await centerScores(); } catch (e) { scores = null; }
  for (const nm of [p1, p2]) {
    if (scores && scores.has(nm) && Number(scores.get(nm)) < c.cost) {
      return { ok: false, error: nm + ' 积分不足：参与需要 ' + c.cost + ' 分，当前 ' + scores.get(nm) + ' 分' };
    }
  }

  const match = {
    id: uid('mth'), p1, p2, cost: c.cost, reward: c.reward, winTarget: c.winTarget,
    status: 'playing', winner: '', createdAt: new Date().toISOString(), finishedAt: ''
  };
  // 先扣两位选手的参与分
  try {
    await centerAdjust(p1, -c.cost, '心算对决参与费', 'math:' + match.id, '心算对决');
  } catch (e) { return { ok: false, error: p1 + ' 扣分失败：' + e.message, code: 503 }; }
  try {
    await centerAdjust(p2, -c.cost, '心算对决参与费', 'math:' + match.id, '心算对决');
  } catch (e) {
    try { await centerAdjust(p1, c.cost, '心算对决开局失败退回', 'mathrefund:' + match.id, '心算对决'); } catch (e2) { /* 忽略 */ }
    return { ok: false, error: p2 + ' 扣分失败：' + e.message + '（已退回 ' + p1 + ' 的参与分）', code: 503 };
  }
  j.matches.push(match);
  if (j.matches.length > 300) j.matches = j.matches.slice(-300);
  mathSave(j);
  return {
    ok: true,
    data: { match: { id: match.id, p1, p2, cost: c.cost, reward: c.reward, winTarget: c.winTarget }, info: mathInfo() }
  };
}
async function mathFinish(body) {
  const j = mathLoad();
  const id = String((body && body.id) || '').trim();
  const winner = String((body && body.winner) || '').trim();
  const m = j.matches.find(x => x && x.id === id);
  if (!m) return { ok: false, error: '对局不存在', code: 404 };
  if (m.status !== 'playing') {
    if (m.status.startsWith('done')) {
      return { ok: true, data: { already: true, match: m, message: '该对局已结算' } };
    }
    return { ok: false, error: '该对局已结束' };
  }
  if (winner !== 'p1' && winner !== 'p2') return { ok: false, error: '缺少胜者' };
  const wName = winner === 'p1' ? m.p1 : m.p2;
  try {
    await centerAdjust(wName, m.reward, '心算对决获胜奖励', 'mathwin:' + m.id, '心算对决');
  } catch (e) {
    return { ok: false, error: '发放奖励失败：' + e.message, code: 503 };
  }
  m.status = 'done';
  m.winner = winner;
  m.winnerName = wName;
  m.finishedAt = new Date().toISOString();
  mathSave(j);
  return {
    ok: true,
    data: { already: false, match: m, message: wName + ' 获胜，获得 ' + m.reward + ' 分' }
  };
}

function uid(prefix) { return prefix + '_' + crypto.randomBytes(6).toString('hex'); }
function hashPassword(pw, salt) { return crypto.scryptSync(String(pw), salt, 32).toString('hex'); }
function total(s) { return Math.max(0, s.base + s.bonus); }

/* -------------------------------------------------------------------------
   积分中心对接（2026-10 方案 v1.0）
   唯一权威口径 = 积分中心（8787）的试算总分，兑换扣除也写回那里（/api/manual 负数记录）。
   本地 base/bonus 只作镜像与降级：兑换成功后直接对齐到积分中心的新余额。
   积分中心不可用时降级为本地账本，并在返回体里标注 balanceSource。
------------------------------------------------------------------------- */
const CENTER_BASE = process.env.POINTS_BASE_URL || 'http://127.0.0.1:8787';
const CENTER_TIMEOUT = 5000;
const CENTER_FILE = path.join(ROOT, '..', '积分中心', '访问口令.json');
let CENTER = { cookie: '', at: 0, scores: null, cacheAt: 0 };

function centerCode() {
  try {
    const o = JSON.parse(fs.readFileSync(CENTER_FILE, 'utf8'));
    if (o && o.code) return String(o.code).trim();
  } catch (e) { /* 读不到就用默认口令 */ }
  return require('../lib/local-secrets')('center');
}

function centerCall(method, p, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(CENTER_BASE + p); } catch (e) { return reject(new Error('积分中心地址无效')); }
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    if (CENTER.cookie) headers.Cookie = CENTER.cookie;
    const r = http.request({
      host: u.hostname, port: u.port || 80, path: u.pathname + (u.search || ''), method, headers
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) { /* 非 JSON */ }
        for (const line of [].concat(res.headers['set-cookie'] || [])) {
          const m = /(?:^|;\s*)jfzx_sess=([^;]+)/.exec(line);
          if (m && m[1]) CENTER = { ...CENTER, cookie: 'jfzx_sess=' + m[1], at: Date.now() };
        }
        resolve({ status: res.statusCode, json: j, text: j ? null : String(buf).slice(0, 200) });
      });
    });
    r.on('error', (e) => reject(new Error('连接积分中心失败：' + e.message)));
    r.setTimeout(CENTER_TIMEOUT, () => { r.destroy(new Error('积分中心响应超时')); });
    if (payload) r.write(payload);
    r.end();
  });
}

async function centerLogin(force) {
  if (!force && CENTER.cookie && Date.now() - CENTER.at < 8 * 3600 * 1000) return;
  const r = await centerCall('POST', '/api/login', { code: centerCode() });
  if (!r.json || !r.json.ok) throw new Error('积分中心登录失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)));
  if (!CENTER.cookie) throw new Error('积分中心未返回会话');
}

/** 全部分数的名字→总分映射，缓存 15 秒，避免每次刷新都算一遍 */
async function centerScores() {
  if (CENTER.scores && Date.now() - CENTER.cacheAt < 15000) return CENTER.scores;
  await centerLogin();
  let r = await centerCall('GET', '/api/meta');
  if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', '/api/meta'); }
  if (!r.json || r.json.ok === false) throw new Error((r.json && r.json.error) || r.text || ('HTTP ' + r.status));
  const map = new Map();
  (r.json.scores || []).forEach((x) => {
    if (x && x.name) map.set(String(x.name).trim(), Number(x.total) || 0);
  });
  CENTER.scores = map;
  CENTER.cacheAt = Date.now();
  return map;
}

/** 学生当前可用积分：优先积分中心，失败降级本地账本 */
async function balanceOf(s) {
  try {
    const map = await centerScores();
    const k = String(s.name || '').trim();
    if (map.has(k)) return { value: map.get(k), source: 'center' };
    return { value: total(s), source: 'local', reason: '积分中心无该生记录' };
  } catch (e) {
    return { value: total(s), source: 'local', reason: e.message };
  }
}

/** 写一条积分中心手工记录（兑换扣分用负数） */
async function centerAdjust(student, points, reason, note, by) {
  const body = { student, points, reason, note, by: by || '兑换系统' };
  await centerLogin();
  let r = await centerCall('POST', '/api/manual', body);
  if (r.status === 401) { await centerLogin(true); r = await centerCall('POST', '/api/manual', body); }
  if (!r.json || r.json.ok === false) throw new Error((r.json && r.json.error) || r.text || ('HTTP ' + r.status));
  CENTER.cacheAt = 0;
  CENTER.scores = null;
  MONTH_INFO.delete(String(student || '').trim());
  return r.json.record || null;
}

/* ==================== 学生本月摘要（权威口径：积分中心） ====================
 * 一次取「本月至今」的明细，同时得到：
 *   · 本月正向得分合计（页面「本月获得」）
 *   · 今天是否有违纪/迟到（兑换资格判定）
 * 缓存 60 秒，避免 dashboard 与兑换校验重复拉取。
 */
const MONTH_INFO = new Map();

async function studentMonthInfo(name) {
  const now = Date.now();
  const hit = MONTH_INFO.get(name);
  if (hit && now - hit.at < 60000) return hit;

  const out = { at: now, earned: 0, spent: 0, todayVio: [], ok: false };
  try {
    const d = new Date();
    const z = (n) => String(n).padStart(2, '0');
    const first = `${d.getFullYear()}-${z(d.getMonth() + 1)}-01`;
    const today = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
    await centerLogin();
    const p = '/api/student?name=' + encodeURIComponent(name) + '&range=custom&from=' + first + '&to=' + today;
    let r = await centerCall('GET', p);
    if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', p); }
    if (r.json && r.json.ok) {
      out.ok = true;
      const groups = r.json.groups || {};
      Object.keys(groups).forEach((cat) => {
        (groups[cat] || []).forEach((e) => {
          if (!e || e.enabled === false) return;
          const pts = Number(e.points) || 0;
          const dd = String(e.date || '');
          if (dd < first || dd > today) return;
          if (pts > 0) out.earned += pts;
          if ((cat === 'violation' || cat === 'late') && dd === today) {
            out.todayVio.push(String(e.title || e.detail || e.sub || '违纪').slice(0, 14));
          }
        });
      });
      out.earned = Math.round(out.earned * 10) / 10;
    }
  } catch (e) { /* 取不到就按 0 处理，不阻塞页面 */ }
  MONTH_INFO.set(name, out);
  return out;
}

/* ==================== 学生进入时的 AI 祝福 ====================
 * 每次进入学生端请求一句鼓励语（≤15 字），结合总分/排名/近三天表现。
 * 同一学生 30 分钟内复用，避免反复调用；AI 不可用时用本地模板兜底。
 */
const AI_CFG_FILE = path.join(__dirname, '..', 'ai-config.json');
const BLESSING_TTL = 30 * 60 * 1000;
const BLESSING = new Map();          // name -> { text, at }
const BLESSING_FALLBACK = [
  '你这一周的踏实都在悄悄积累，别急，时间会替你记着每一分努力',
  '把每天该做的事做扎实，结果自然会来，你已经走在正确的路上',
  '记得给自己留一点喘息的空隙，走稳比走快更重要，你做得很好',
  '这一周的细小坚持，正在慢慢变成你身上的底气，按自己的节奏来',
  '卡住的地方不用慌，慢一点理清楚，你比你以为的更有韧性',
  '不必和别人比进度，把今天这一页写工整，就是很了不起的事',
];

function readAiCfg() {
  try {
    const j = JSON.parse(fs.readFileSync(AI_CFG_FILE, 'utf8'));
    const key = process.env.DEEPSEEK_API_KEY || String(j.apiKey || '').trim();
    if (!key) return null;
    return {
      apiKey: key,
      baseUrl: String(j.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, ''),
      model: String(j.blessingModel || 'deepseek-chat'),
    };
  } catch (e) { return null; }
}

function aiChat(cfg, messages, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(cfg.baseUrl + '/chat/completions'); } catch (e) { return reject(new Error('AI 地址无效')); }
    const payload = Buffer.from(JSON.stringify({
      model: cfg.model, messages, temperature: 0.95, max_tokens: 80, stream: false,
    }), 'utf8');
    const mod = u.protocol === 'https:' ? https : http;
    const r = mod.request({
      host: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + (u.search || ''),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.apiKey,
        'Content-Length': payload.length,
      },
    }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(b); } catch (e) { }
        if (!j) return reject(new Error('AI 返回异常'));
        if (j.error) return reject(new Error(j.error.message || 'AI 接口错误'));
        const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        if (!t) return reject(new Error('AI 未返回内容'));
        resolve(String(t));
      });
    });
    r.on('error', reject);
    r.setTimeout(timeoutMs || 9000, () => { r.destroy(new Error('AI 超时')); });
    r.write(payload); r.end();
  });
}

function fallbackBlessing(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) % 9973;
  return BLESSING_FALLBACK[h % BLESSING_FALLBACK.length];
}

/** 去掉引号/换行，控制在 30 字内；超长时优先在逗号处收尾，避免断句 */
function cleanBlessing(t) {
  let s = String(t || '')
    .replace(/["'“”‘’「」『』\r\n\t]/g, '')
    .replace(/\s+/g, '')
    .trim();
  s = s.replace(/[。！!，,、；;：:]+$/g, '');
  const chars = [...s];
  if (chars.length > 32) {
    const cut = chars.slice(0, 30);
    let idx = -1;
    for (let i = cut.length - 1; i >= 16; i--) {
      if ('，、；,;'.indexOf(cut[i]) >= 0) { idx = i; break; }
    }
    s = (idx > 0 ? cut.slice(0, idx) : cut).join('');
  }
  return s;
}

async function studentRankInfo(s) {
  try {
    const map = await centerScores();
    const key = String(s.name || '').trim();
    const arr = Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    const idx = arr.findIndex(([n]) => String(n).trim() === key);
    return { rank: idx >= 0 ? idx + 1 : null, total: arr.length, score: map.has(key) ? map.get(key) : null };
  } catch (e) { return { rank: null, total: 0, score: null }; }
}

/** 近 7 天的表现画像（作业/纪律/宿舍/加分事件），作为 AI 写作素材 */
async function studentWeekInfo(name) {
  try {
    await centerLogin();
    const p = '/api/student?name=' + encodeURIComponent(name) + '&range=7d';
    let r = await centerCall('GET', p);
    if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', p); }
    if (!r.json || r.json.ok === false) return null;
    const groups = r.json.groups || {};

    const st = { add: 0, minus: 0, hw: {}, vio: [], late: 0, daily: 0, dorm: 0, manual: [], exams: [], net3: 0 };
    const z = (n) => String(n).padStart(2, '0');
    const d3 = new Date(Date.now() - 3 * 86400000);
    const from3 = `${d3.getFullYear()}-${z(d3.getMonth() + 1)}-${z(d3.getDate())}`;

    Object.keys(groups).forEach((cat) => {
      (groups[cat] || []).forEach((e) => {
        if (!e || e.enabled === false) return;
        const pts = Number(e.points) || 0;
        if (pts > 0) st.add += pts; else if (pts < 0) st.minus += -pts;
        const d = String(e.date || '');
        if (d && d >= from3) st.net3 += pts;
        if (cat === 'homework') {
          const k = String(e.sub || 'done');
          st.hw[k] = (st.hw[k] || 0) + 1;
        } else if (cat === 'violation') {
          if (pts < 0) st.vio.push(String(e.title || e.detail || e.sub || '违纪').slice(0, 14));
        } else if (cat === 'late') {
          st.late += 1;
        } else if (cat === 'daily_clean') {
          st.daily += 1;
        } else if (cat === 'dorm_clean') {
          st.dorm += 1;
        } else if (cat === 'manual') {
          const t = String(e.title || '').trim();
          if (t) st.manual.push(t.slice(0, 16));
        } else if (cat === 'exam' || cat === 'quiz') {
          if (pts > 0 && e.title) st.exams.push(`${String(e.title).slice(0, 12)} ${e.rate != null ? '得分率 ' + e.rate + '%' : ''}`.trim());
        }
      });
    });
    st.add = Math.round(st.add * 10) / 10;
    st.minus = Math.round(st.minus * 10) / 10;
    st.net3 = Math.round(st.net3 * 10) / 10;
    return st;
  } catch (e) { return null; }
}

/** 把本周画像转成给人（AI）看的几行说明 */
function describeWeek(st) {
  if (!st) return [];
  const L = [];
  const hw = st.hw || {};
  const parts = [];
  if (hw.excellent) parts.push(`优秀 ${hw.excellent} 次`);
  if (hw.done) parts.push(`按时 ${hw.done} 次`);
  if (hw.poor) parts.push(`质量较差 ${hw.poor} 次`);
  if (hw.miss) parts.push(`缺交 ${hw.miss} 次`);
  const lateLeave = (hw.late || 0) + (hw.leave || 0);
  if (lateLeave) parts.push(`补交或请假 ${lateLeave} 次`);
  if (parts.length) L.push(`作业：${parts.join('、')}`);
  // 日常与宿舍合并成一条，避免 AI 反复围绕同一件事
  const daily = [];
  if (st.daily) daily.push(`无违纪 ${st.daily} 天`);
  if (st.dorm) daily.push(`宿舍卫生达标 ${st.dorm} 天`);
  if (daily.length) L.push(`日常表现：${daily.join(' · ')}`);
  if (st.late) L.push(`迟到 ${st.late} 次`);
  if (st.vio.length) L.push(`违纪：${st.vio.slice(0, 2).join('、')}`);
  if (st.manual.length) L.push(`老师特别加分：${st.manual.slice(0, 2).join('、')}`);
  if (st.exams.length) L.push(`测验：${st.exams.slice(0, 2).join('；')}`);
  L.push(`一周加分 ${st.add} 分、扣分 ${st.minus} 分`);
  return L;
}

/** 每句话换一个切入角度，避免千篇一律 */
const BLESSING_ANGLES = [
  '就他本周养成的一个具体好习惯展开，肯定它带来的变化',
  '从他这周的一点小进步说起，顺着给一个下一步的小目标',
  '用一句古诗或名言自然引出，再落到他这周的真实表现上',
  '像老师随口聊起那样，点出他某个不显眼但值得夸的细节',
  '先肯定他的坚持，再温和提一个可以改进的小地方',
  '把他这周最亮眼的一件事放大，说清这件事为什么可贵',
  '从他的一个短板说起，但用鼓励的方式，不批评',
];

async function buildBlessing(s, force) {
  const now = Date.now();
  const hit = BLESSING.get(s.name);
  // 强制刷新也做 15 秒节流（只对「上一次手动刷新」计时），避免连点把 AI 打爆
  if (hit && force && now - (hit.forcedAt || 0) < 15000) {
    return { text: hit.text, source: 'cache', throttled: true };
  }
  if (hit && !force && now - hit.at < BLESSING_TTL) return { text: hit.text, source: 'cache' };

  const cfg = readAiCfg();
  if (cfg && cfg.apiKey) {
    const [rank, week] = await Promise.all([studentRankInfo(s), studentWeekInfo(s.name)]);
    const lines = describeWeek(week);
    if (rank.score != null) {
      lines.unshift(`当前积分 ${rank.score} 分` + (rank.rank ? `，全班 ${rank.total} 人里排第 ${rank.rank}` : ''));
    }
    const angle = BLESSING_ANGLES[Math.floor(Math.random() * BLESSING_ANGLES.length)];
    const messages = [
      {
        role: 'system',
        content: '你是高三班主任，说话有温度、有细节，不喊口号。只输出一句话：20~30 个汉字，'
          + '不加引号、不加解释、不换行、结尾不带标点。严禁出现「加油、继续努力、再接再厉、更上一层楼、砥砺前行、稳住、向前冲」这类空话。',
      },
      {
        role: 'user',
        content: `给「${s.name}」写一句这周想对他说的话。\n`
          + `他的本周表现：\n${lines.length ? lines.map((x) => '· ' + x).join('\n') : '（暂无详细记录）'}\n\n`
          + `要求：\n`
          + `1) 内容要和他这周的情况相关即可——作业、纪律、宿舍、测验，或者整体的学习状态、心态、节奏都可以，不必硬扣某一件具体的事；\n`
          + `2) 不要只谈积分和排名；\n`
          + `3) 可以引用一句古诗或名言，贴合就行，不要生硬堆砌；\n`
          + `4) 这次的角度：${angle}；\n`
          + `5) 语气像一个了解他的老师当面对他说，不要写成标语；\n`
          + `6) 严格控制在 20~30 字，句子必须完整收尾，宁短勿长，不要写到一半；\n`
          + `7) 同一件事只说一次；素材少的时候可以谈状态、节奏或习惯，但**不要编造**数据里没有的具体行为（比如"帮同学讲题""给同桌分零食"）。`,
      },
    ];
    try {
      const text = cleanBlessing(await aiChat(cfg, messages, 9000));
      if (text) {
        BLESSING.set(s.name, { text, at: now, forcedAt: force ? now : ((hit && hit.forcedAt) || 0) });
        return { text, source: 'ai' };
      }
    } catch (e) {
      console.log('[blessing] AI 失败，用模板兜底：' + e.message);
    }
  }
  const fb = fallbackBlessing(s.name);
  BLESSING.set(s.name, { text: fb, at: now, forcedAt: force ? now : ((hit && hit.forcedAt) || 0) });
  return { text: fb, source: 'fallback' };
}

/** 积分中心「七日冲分榜」：按学生统计近 7 天正向得分（口径与总表一致），缓存 5 分钟 */
let WEEK_TOP = { at: 0, list: null };
async function centerWeekTop() {
  if (WEEK_TOP.list && Date.now() - WEEK_TOP.at < 5 * 60 * 1000) return WEEK_TOP.list;
  await centerLogin();
  let r = await centerCall('GET', '/api/week-top?days=7&limit=5');
  if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', '/api/week-top?days=7&limit=5'); }
  if (!r.json || r.json.ok === false) throw new Error((r.json && r.json.error) || r.text || ('HTTP ' + r.status));
  WEEK_TOP = { at: Date.now(), list: (r.json.list || []).map((x) => ({ name: x.name, points: x.points })) };
  return WEEK_TOP.list;
}

function applyPoints(s, delta) {
  if (delta > 0) { s.bonus += delta; return delta; }
  let need = -delta;
  const fromBonus = Math.min(s.bonus, need); s.bonus -= fromBonus; need -= fromBonus;
  const fromBase = Math.min(s.base, need); s.base -= fromBase; need -= fromBase;
  return -(fromBonus + fromBase);
}

/** 撤销一条加减分记录：按相反方向回退积分，返回 { reverted, complete } */
function revertPoints(s, points) {
  if (points > 0) {
    // 撤销加分：先收回奖励分，不足再收基础分
    let need = points;
    const fromBonus = Math.min(s.bonus, need); s.bonus -= fromBonus; need -= fromBonus;
    const fromBase = Math.min(s.base, need); s.base -= fromBase; need -= fromBase;
    return { reverted: points - need, complete: need === 0 };
  }
  // 撤销扣分：先补回基础分（最多回到 100），剩余补到奖励分
  let back = -points;
  const toBase = Math.min(100 - s.base, back); s.base += toBase; back -= toBase;
  s.bonus += back;
  return { reverted: -points, complete: true };
}

function json(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers
  });
  res.end(body);
}
const ok = (res, data, extra) => json(res, 200, { ok: true, data }, extra);
const fail = (res, msg, status = 400) => json(res, status, { ok: false, error: msg });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    try { req.setEncoding('utf8'); } catch (e) { /* 已设置则忽略 */ }
    req.on('data', (c) => {
      buf += c;
      if (buf.length > 1e6) { reject(new Error('请求体过大')); req.destroy(); }
    });
    req.on('end', () => {
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch { reject(new Error('请求格式错误')); }
    });
    req.on('error', reject);
  });
}

/** 大请求体（图片 base64 上传用），上限默认 8MB */
function readBodyBig(req, max) {
  return new Promise((resolve, reject) => {
    let buf = '';
    try { req.setEncoding('utf8'); } catch (e) { /* 已设置则忽略 */ }
    req.on('data', (c) => {
      buf += c;
      if (buf.length > (max || 8e6)) { reject(new Error('图片过大，请压缩后再传')); req.destroy(); }
    });
    req.on('end', () => {
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('请求格式错误')); }
    });
    req.on('error', reject);
  });
}

/** 把 base64 dataURL 存进 public/uploads，返回可访问路径 */
function saveQuizImage(dataUrl, prefix) {
  const m = /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('图片格式不支持（仅 JPG / PNG / WEBP）');
  const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (!buf.length) throw new Error('图片内容为空');
  if (buf.length > 6 * 1024 * 1024) throw new Error('图片超过 6MB，请压缩后再传');
  const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
  const dir = path.join(PUBLIC_DIR, 'uploads');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const name = (prefix || 'quiz') + '_' + dateKey() + '_' + Date.now() + '.' + ext;
  fs.writeFileSync(path.join(dir, name), buf);
  return '/uploads/' + name;
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > -1) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

// ---------------------------------------------------------------------------
// 会话（同一账号可在多台设备同时登录，各自独立；会话落盘，服务重启不掉线）
// ---------------------------------------------------------------------------
const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');
const sessions = new Map();
const SESSION_TTL = 12 * 3600 * 1000;
let sessionDirty = false;
let sessionTimer = null;

// 积分管理后台口令（唯一登录方式；默认与积分中心一致 [本地配置口令]）
const ADMIN_CODE_FILE = path.join(DATA_DIR, '访问口令.json');
const ADMIN_CODE_DEFAULT = require('../lib/local-secrets')('exchange');
function adminCode() {
  try {
    if (fs.existsSync(ADMIN_CODE_FILE)) {
      const o = JSON.parse(fs.readFileSync(ADMIN_CODE_FILE, 'utf8')) || {};
      const c = String(o.code || '').trim();
      if (c) return c;
    } else {
      ensureDataDir();
      fs.writeFileSync(ADMIN_CODE_FILE, JSON.stringify({ code: ADMIN_CODE_DEFAULT, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
    }
  } catch (e) { /* ignore */ }
  return ADMIN_CODE_DEFAULT;
}

function loadSessions() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) || {};
    const now = Date.now();
    let n = 0;
    for (const [token, s] of Object.entries(raw)) {
      if (s && s.uid && s.role && s.exp > now) { sessions.set(token, s); n++; }
    }
    if (n) console.log('  已恢复 ' + n + ' 个未过期会话（多端免重新登录）');
  } catch (e) {
    console.warn('  会话文件读取失败，已忽略：' + e.message);
  }
}

function flushSessions() {
  if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
  if (!sessionDirty) return;
  try {
    ensureDataDir();
    const now = Date.now();
    const obj = {};
    for (const [token, s] of sessions) if (s.exp > now) obj[token] = s;
    const tmp = SESSION_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, SESSION_FILE);
    sessionDirty = false;
  } catch (e) {
    console.error('会话保存失败：', e.message);
  }
}

function persistSessions() {
  sessionDirty = true;
  if (sessionTimer) return;
  sessionTimer = setTimeout(flushSessions, 400);
}

function createSession(user, role) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { uid: user.id, role, exp: Date.now() + SESSION_TTL, touch: Date.now() });
  persistSessions();
  return token;
}
function getSession(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(token); persistSessions(); return null; }
  const now = Date.now();
  s.exp = now + SESSION_TTL;
  // 活跃时间最多每 5 分钟落盘一次，避免每个请求都写文件
  if (!s.touch || now - s.touch > 5 * 60 * 1000) { s.touch = now; persistSessions(); }
  return { ...s, token };
}
function currentUser(sess) {
  if (!sess) return null;
  if (sess.role === 'teacher') {
    // 口令登录的虚拟管理员（不属于 db.teachers，但拥有教师端全部权限）
    if (sess.uid === '__admin__') return { id: '__admin__', name: '积分管理后台', title: '口令登录', className: '' };
    return db.teachers.find((t) => t.id === sess.uid) || null;
  }
  if (sess.role === 'student-access') return null;
  return db.students.find((s) => s.id === sess.uid) || null;
}
function requireRole(req, res, role) {
  const sess = getSession(req);
  if (!sess) { fail(res, '登录状态已失效，请重新登录', 401); return null; }
  if (sess.role !== role) { fail(res, '无访问权限', 403); return null; }
  const user = currentUser(sess);
  if (!user) { fail(res, '账号不存在', 401); return null; }
  return { sess, user };
}

// 定期清理过期会话
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [token, s] of sessions) {
    if (s.exp <= now) { sessions.delete(token); changed = true; }
  }
  if (changed) persistSessions();
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// SSE 实时推送（同时统计在线终端，供教师端查看「多端在线」）
// ---------------------------------------------------------------------------
const sseClients = new Map(); // res -> { role, uid, ip, ua, since, last }
let onlineTimer = null;

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = fwd || (req.socket && req.socket.remoteAddress) || '';
  return raw.replace(/^::ffff:/, '').replace(/^::1$/, '127.0.0.1');
}

function describeUA(ua) {
  const u = String(ua || '');
  const os = /iPhone/i.test(u) ? 'iPhone'
    : /iPad/i.test(u) ? 'iPad'
      : /Android/i.test(u) ? 'Android'
        : /Macintosh|Mac OS X/i.test(u) ? 'Mac'
          : /Windows/i.test(u) ? 'Windows'
            : /Linux/i.test(u) ? 'Linux' : '未知设备';
  const br = /Edg\//i.test(u) ? 'Edge'
    : /OPR\/|Opera/i.test(u) ? 'Opera'
      : /Firefox\//i.test(u) ? 'Firefox'
        : /Chrome\//i.test(u) ? 'Chrome'
          : /Safari\//i.test(u) ? 'Safari' : '浏览器';
  return os + ' · ' + br;
}

function notifyOnline() {
  if (onlineTimer) return;
  onlineTimer = setTimeout(() => {
    onlineTimer = null;
    broadcast('online', { online: sseClients.size });
  }, 600);
}

function broadcast(type, payload = {}) {
  const msg = `data: ${JSON.stringify({ type, payload, rev: db.meta.rev || 0, at: Date.now() })}\n\n`;
  for (const [res] of sseClients) {
    try { res.write(msg); } catch { sseClients.delete(res); }
  }
}
setInterval(() => {
  for (const [res, info] of sseClients) {
    try { res.write(': ping\n\n'); info.last = Date.now(); } catch { sseClients.delete(res); }
  }
}, 25000).unref();

// ---------------------------------------------------------------------------
// 业务：兑换
// ---------------------------------------------------------------------------
function redemptionCount(studentId, rewardId, limitType) {
  const key = periodKey(limitType);
  return db.redemptions.filter((r) => {
    if (r.status === 'cancelled' || r.status === 'rejected') return false;
    if (r.studentId !== studentId || r.rewardId !== rewardId) return false;
    return periodKey(limitType, new Date(r.createdAt)) === key;
  }).length;
}

function rewardState(student, reward, balance) {
  const t = balance == null ? total(student) : Number(balance);
  const state = {
    id: reward.id,
    name: reward.name,
    cost: reward.cost,
    icon: reward.icon,
    note: reward.note,
    limitType: reward.limitType,
    limitCount: reward.limitCount || 0,
    used: reward.limitType ? redemptionCount(student.id, reward.id, reward.limitType) : 0,
    available: true,
    reason: ''
  };
  if (!reward.enabled) { state.available = false; state.reason = '暂未开放'; return state; }
  state.balance = t;
  if (t <= 0) {
    state.available = false;
    state.reason = t < 0 ? `当前积分为 ${t} 分，先补正再兑换` : '积分为 0，先去赚分吧';
    return state;
  }
  if (t < reward.cost) { state.available = false; state.reason = `还差 ${reward.cost - t} 分`; return state; }
  // 兑换后需保留的最低分（EXCHANGE_MIN=0 时即「花光也允许」）
  if (EXCHANGE_MIN > 0 && t - reward.cost < EXCHANGE_MIN) {
    state.available = false;
    state.reason = `兑换后余额只剩 ${t - reward.cost} 分（需保留 ${EXCHANGE_MIN} 分）`;
    return state;
  }
  if (reward.limitType && reward.limitCount && state.used >= reward.limitCount) {
    const label = reward.limitType === 'day' ? '今日' : reward.limitType === 'week' ? '本周' : '本月';
    state.available = false;
    state.reason = `${label}已达上限`;
    return state;
  }
  if (reward.noConsecutive) {
    const last = db.redemptions
      .filter((r) => r.studentId === student.id && r.rewardId === reward.id && r.status === 'done')
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
    if (last) {
      const yesterday = new Date(Date.now() - 864e5);
      if (dateKey(new Date(last.createdAt)) === dateKey(yesterday)) {
        state.available = false;
        state.reason = '不可连续两天使用';
      }
    }
  }
  return state;
}

/** 执行兑换：扣积分中心 + 落一条兑换记录。
    approved=true 直接完成（导师代兑），false 则待批准（学生自兑，先扣分冻结）。
    余额不足 / 积分中心不可用会 throw（err.code 可能是 503）。 */
async function redeemFor(s, reward, by, approved) {
  const bal = await balanceOf(s);
  if (bal.value <= 0) {
    throw new Error(bal.value < 0 ? `当前积分为 ${bal.value} 分，先补正再兑换` : '积分为 0，先去赚分吧');
  }
  // 兑换资格 = 今天没有违纪/迟到记录
  const mi = await studentMonthInfo(s.name);
  if (mi.ok && mi.todayVio.length) {
    throw new Error(`今天有违纪记录（${mi.todayVio[0]}），明天才能兑换`);
  }
  const state = rewardState(s, reward, bal.value);
  if (!state.available) throw new Error(state.reason || '暂不可兑换');
  if (bal.value < reward.cost) throw new Error('积分不足');

  let fromBonus = 0;
  let fromBase = 0;
  if (bal.source === 'center') {
    try {
      await centerAdjust(s.name, -reward.cost, `兑换「${reward.name}」`, reward.id, by);
    } catch (e) {
      const err = new Error('积分中心未连接，暂不能兑换（' + e.message + '）');
      err.code = 503;
      throw err;
    }
    fromBonus = reward.cost;
    s.base = 0;                                   // 本地只作镜像
    s.bonus = Math.max(0, bal.value - reward.cost);
  } else {
    let need = reward.cost;
    fromBonus = Math.min(s.bonus, need); s.bonus -= fromBonus; need -= fromBonus;
    fromBase = Math.min(s.base, need); s.base -= fromBase; need -= fromBase;
    if (need > 0) { s.bonus += fromBonus; s.base += fromBase; throw new Error('积分不足'); }
  }

  const at = new Date().toISOString();
  const redemption = {
    id: uid('r'), studentId: s.id, rewardId: reward.id, rewardName: reward.name,
    cost: reward.cost, yuan: Math.round((reward.cost / 10) * 100) / 100,
    fromBonus, fromBase, status: approved ? 'done' : 'pending',
    operator: by, createdAt: at, balanceSource: bal.source,
    approver: approved ? by : null, approved: !!approved,
    approvedAt: approved ? at : null,
  };
  db.redemptions.unshift(redemption);
  db.logs.unshift({
    id: uid('l'), studentId: s.id, type: 'redeem', points: -reward.cost,
    reason: approved ? `兑换「${reward.name}」（${by} 代兑并批准）` : `兑换「${reward.name}」（待批准）`,
    category: '积分兑换', operator: by, createdAt: at,
  });
  save();
  broadcast('redeem', { studentId: s.id, studentName: s.name, rewardName: reward.name, cost: reward.cost, approved });
  return redemption;
}

// ---------------------------------------------------------------------------
// 业务：加减分限额
// ---------------------------------------------------------------------------
function todayPositive(studentId, predicate) {
  const k = dateKey();
  return db.logs
    .filter((l) => l.studentId === studentId && l.points > 0 && dateKey(new Date(l.createdAt)) === k)
    .filter(predicate || (() => true))
    .reduce((a, l) => a + l.points, 0);
}

function countThisWeek(studentId, presetId) {
  const k = weekKey();
  return db.logs.filter((l) => l.studentId === studentId && l.presetId === presetId &&
    weekKey(new Date(l.createdAt)) === k).length;
}

/** 积分抽奖奖品表：1分30% / 3分40% / 5分16% / 10分9% / 15分4% / 20分1%，数学期望 = 4 分 */
const LOTTERY_TABLE = [
  { prize: 1, pct: 30 }, { prize: 3, pct: 40 }, { prize: 5, pct: 16 },
  { prize: 10, pct: 9 }, { prize: 15, pct: 4 }, { prize: 20, pct: 1 }
];
function drawLotteryPrize() {
  let r = Math.random() * 100;
  for (const t of LOTTERY_TABLE) {
    if (r < t.pct) return t.prize;
    r -= t.pct;
  }
  return LOTTERY_TABLE[LOTTERY_TABLE.length - 1].prize;
}

// 最近中奖明细：内存环形缓冲 + 落盘（重启后仍可看到）
const LOTTERY_FILE = path.join(DATA_DIR, 'lottery-recent.json');
let LOTTERY_RECENT = [];
try {
  const j = JSON.parse(fs.readFileSync(LOTTERY_FILE, 'utf8'));
  if (Array.isArray(j)) LOTTERY_RECENT = j.slice(0, 30);
} catch (e) { /* 无文件则空 */ }
function pushLottery(rec) {
  LOTTERY_RECENT.unshift(rec);
  if (LOTTERY_RECENT.length > 30) LOTTERY_RECENT = LOTTERY_RECENT.slice(0, 30);
  try { ensureDataDir(); fs.writeFileSync(LOTTERY_FILE, JSON.stringify(LOTTERY_RECENT), 'utf8'); } catch (e) { /* 忽略 */ }
}

// ---------------------------------------------------------------------------
// API 路由
// ---------------------------------------------------------------------------
async function handleApi(req, res, pathname, query) {
  const method = req.method;
  ensureDisciplineBonus();

  // ---- 登录 / 登出 / 当前用户 ----
  if (pathname === '/api/login' && method === 'POST') {
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) return fail(res, '请输入账号和密码');

    // 学生端统一账号：登录后进入学生积分墙，点自己姓名再进兑换商城
    const access = db.meta.studentAccess;
    if (access && access.username === username) {
      if (hashPassword(password, access.salt) !== access.passwordHash) return fail(res, '密码错误', 401);
      const token = createSession({ id: 'access_student' }, 'student-access');
      return json(res, 200, {
        ok: true,
        data: { role: 'student-access', name: '学生端', redirect: '/board.html' }
      }, { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
    }

    // 教师账号登录已取消：教师/管理员统一用「积分管理后台」口令登录
    const student = db.students.find((s) => s.username === username || s.sid === username);
    if (!student) return fail(res, '账号不存在（教师请用积分管理后台口令登录）', 401);
    if (hashPassword(password, student.salt) !== student.passwordHash) return fail(res, '密码错误', 401);

    // 密码只用于「兑换确认」，不再拦在登录环节：未设密码也能正常进入学生端
    const needSetPwd = student.pwdSet !== true;
    const token = createSession(student, 'student');
    return json(res, 200, {
      ok: true,
      data: { role: 'student', name: student.name, needSetPwd, redirect: '/student.html' }
    }, { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
  }

  // ---- 积分管理后台：口令登录（唯一入口） ----
  if (pathname === '/api/admin/login' && method === 'POST') {
    const body = await readBody(req);
    const code = String(body.code || '').trim();
    if (!code) return fail(res, '请输入口令');
    if (code !== adminCode()) return fail(res, '口令不正确', 401);
    const token = createSession({ id: '__admin__' }, 'teacher');
    return json(res, 200, { ok: true, data: { role: 'teacher', name: '积分管理后台', redirect: '/teacher.html' } },
      { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
  }

  // ---- 积分管理后台：积分规则调控（代理积分中心，仅前向改写历史） ----
  if (pathname === '/api/teacher/points-config' && (method === 'GET' || method === 'POST')) {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try {
      await centerLogin();
      if (method === 'GET') {
        let r = await centerCall('GET', '/api/config');
        if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', '/api/config'); }
        if (!r.json || r.json.ok === false) return fail(res, '读取规则失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)), 502);
        return ok(res, { config: r.json.config, forwardOnly: true });
      }
      let payload = {};
      try { payload = (await readBody(req)) || {}; } catch (e) { return fail(res, '配置格式错误'); }
      const cfg = payload && payload.config ? payload.config : payload;
      if (!cfg || !Array.isArray(cfg.categories)) return fail(res, '配置缺少 categories');
      let r = await centerCall('POST', '/api/config', { config: cfg, by: '积分管理后台' });
      if (r.status === 401) { await centerLogin(true); r = await centerCall('POST', '/api/config', { config: cfg, by: '积分管理后台' }); }
      if (!r.json || r.json.ok === false) return fail(res, '保存规则失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)), 502);
      return ok(res, { config: r.json.config, forwardOnly: true });
    } catch (e) {
      return fail(res, '积分中心不可用：' + e.message, 502);
    }
  }

  // 积分清空：二次密码由积分中心校验（[本地配置口令]），此处只做鉴权与转发
  if (pathname === '/api/teacher/points-reset' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = (await readBody(req)) || {}; } catch (e) { return fail(res, '请求格式错误'); }
    const pwd = String((body && body.password) || '').trim();
    if (!pwd) return fail(res, '请输入清空密码');
    if (String((body && body.confirm) || '').toUpperCase() !== 'CLEAR') return fail(res, '未确认清空操作');
    const whoName = (auth.user && auth.user.name) || '口令登录';
    const operator = whoName === '积分管理后台' ? whoName : '积分管理后台(' + whoName + ')';
    try {
      await centerLogin();
      const payload = { password: pwd, confirm: 'CLEAR', by: operator };
      let r = await centerCall('POST', '/api/points-reset', payload);
      if (r.status === 401) {
        // 密码错误与「积分中心会话过期」都是 401，先按文案区分
        if (r.json && /密码/.test(String(r.json.error || ''))) return fail(res, r.json.error, 400);
        await centerLogin(true);
        r = await centerCall('POST', '/api/points-reset', payload);
      }
      if (!r.json || r.json.ok === false) {
        const msg = (r.json && r.json.error) || r.text || ('HTTP ' + r.status);
        return fail(res, '清空失败：' + msg, r.status === 401 ? 400 : 502);
      }
      // 分数已变，清掉本地镜像缓存
      CENTER.scores = null;
      CENTER.cacheAt = 0;
      return ok(res, { countFrom: r.json.countFrom, backup: r.json.backup, before: r.json.before });
    } catch (e) {
      return fail(res, '积分中心不可用：' + e.message, 502);
    }
  }

  if (pathname === '/api/logout' && method === 'POST') {
    const token = parseCookies(req).sid;
    if (token) { sessions.delete(token); persistSessions(); }
    return json(res, 200, { ok: true }, {
      'Set-Cookie': 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
    });
  }

  if (pathname === '/api/me' && method === 'GET') {
    const sess = getSession(req);
    if (!sess) return fail(res, '未登录', 401);
    if (sess.role === 'student-access') {
      return ok(res, { role: 'student-access', name: '学生端' });
    }
    const user = currentUser(sess);
    if (!user) return fail(res, '账号不存在', 401);
    if (sess.role === 'teacher') {
      return ok(res, {
        role: 'teacher', id: user.id, name: user.name,
        title: user.title, className: user.className
      });
    }
    return ok(res, {
      role: 'student', id: user.id, name: user.name, sid: user.sid,
      className: user.className, total: total(user)
    });
  }

  // ---- SSE（学生墙无需登录，各端登录后同样订阅；连接数即在线终端数） ----
  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 3000\n\n');
    const sess = getSession(req);
    res.write(`data: ${JSON.stringify({
      type: 'connected', rev: db.meta.rev || 0, online: sseClients.size + 1
    })}\n\n`);
    sseClients.set(res, {
      role: sess ? sess.role : 'guest',
      uid: sess ? sess.uid : '',
      token: sess ? sess.token : '',
      ip: clientIp(req),
      ua: req.headers['user-agent'] || '',
      since: Date.now(),
      last: Date.now()
    });
    notifyOnline();
    req.on('close', () => {
      sseClients.delete(res);
      notifyOnline();
    });
    return;
  }

  // ---- 数据版本号（各端轮询兜底用，公开） ----
  if (pathname === '/api/version' && method === 'GET') {
    return ok(res, {
      rev: db.meta.rev || 0,
      updatedAt: db.meta.updatedAt || '',
      online: sseClients.size,
      serverTime: new Date().toISOString()
    });
  }

  // ======================= 学生墙（公开） =======================
  // 供教室大屏展示：一次返回全班积分，无需登录
  if (pathname === '/api/board' && method === 'GET') {
    const mk = monthKey();
    const today = dateKey();
    const wkFrom = dateKey(new Date(Date.now() - 6 * 864e5));   // 近 7 天（含今天）
    // 兑换达人 / 兑换动态：只统计「昨天 0 点至今」，历史兑换不再计入排名
    const sinceTs = new Date(shiftDayKey(today, -1) + 'T00:00:00').getTime();
    const cmap = await centerScores().catch(() => null);
    // 已删除（隐藏）学生不出现在积分墙，也不计入班级统计
    const students = db.students.filter((s) => !s.hidden).map((s) => {
      const myLogs = db.logs.filter((l) => l.studentId === s.id && !l.hidden);
      const myRedeems = db.redemptions.filter((r) => r.studentId === s.id && r.status === 'done'
        && new Date(r.createdAt).getTime() >= sinceTs);
      const k = String(s.name || '').trim();
      const bal = cmap && cmap.has(k) ? cmap.get(k) : total(s);
      return {
        id: s.id, name: s.name, sid: s.sid, combo: s.combo || '',
        classNo: s.classNo || '',
        base: s.base, bonus: s.bonus, total: bal,
        frozen: bal <= 0,
        redeemCount: myRedeems.length,
        redeemCost: myRedeems.reduce((a, r) => a + r.cost, 0),
        weekEarned: myLogs
          .filter((l) => l.points > 0 && l.type !== 'refund' && l.type !== 'system' && dateKey(new Date(l.createdAt)) >= wkFrom)
          .reduce((a, l) => a + l.points, 0),
        monthEarned: myLogs
          .filter((l) => l.points > 0 && monthKey(new Date(l.createdAt)) === mk)
          .reduce((a, l) => a + l.points, 0),
        redeemedToday: myRedeems.some((r) => dateKey(new Date(r.createdAt)) === today)
      };
    });
    // 名次：同分并列
    const sorted = [...students].sort((a, b) => b.total - a.total);
    sorted.forEach((s, i) => {
      s.rank = i > 0 && sorted[i - 1].total === s.total ? sorted[i - 1].rank : i + 1;
    });

    const classTotal = students.reduce((a, s) => a + s.total, 0);

    // 七日冲分榜：优先用积分中心的全口径正向得分（含自动奖励/作业等），失败回落本系统流水
    let topWeek = [];
    try {
      topWeek = await centerWeekTop();
    } catch (e) {
      topWeek = [...students].filter((s) => s.weekEarned > 0)
        .sort((a, b) => b.weekEarned - a.weekEarned || a.name.localeCompare(b.name, 'zh'))
        .slice(0, 5)
        .map((s) => ({ name: s.name, points: s.weekEarned }));
    }

    return ok(res, {
      meta: {
        school: db.meta.school || '', className: db.meta.className || '',
        notice: db.meta.notice || '', quickEnter: db.meta.quickEnter !== false,
        domain: db.meta.domain || DEFAULT_DOMAIN, exchangeMin: EXCHANGE_MIN,
        bulletin: db.meta.bulletin || '', bulletinAt: db.meta.bulletinAt || ''
      },
      stats: {
        count: students.length,
        classTotal,
        avg: students.length ? Math.round(classTotal / students.length) : 0,
        frozenCount: students.filter((s) => s.frozen).length,
        todayRedeem: db.redemptions.filter((r) => r.status === 'done' && dateKey(new Date(r.createdAt)) === today).length,
        monthRedeem: db.redemptions.filter((r) => r.status === 'done' && monthKey(new Date(r.createdAt)) === mk).length
      },
      guide: db.meta.guide,
      students,
      recentRedemptions: db.redemptions.filter((r) => r.status === 'done'
        && new Date(r.createdAt).getTime() >= sinceTs).slice(0, 10).map((r) => ({ ...r, studentName: (db.students.find((s) => s.id === r.studentId) || {}).name || '—' })),
      pendingRedemptions: db.redemptions.filter((r) => r.status === 'pending').slice(0, 20).map((r) => ({ ...r, studentName: (db.students.find((s) => s.id === r.studentId) || {}).name || '—' })),
      topWeek,
      updatedAt: new Date().toISOString()
    });
  }

  // 积分商城（公开只读）：不登录任何账号也能查看全部可兑换商品
  // 学风擂台（公开只读）：本周对阵与实时比分 + 上一周赛果
  // 结算写积分中心由服务端定时/惰性触发，前端没有任何写入口，避免被随意触发加分
  if (pathname === '/api/arena' && method === 'GET') {
    try { await ARENA.ensureSettlement(); } catch (e) { /* 结算失败不影响查看 */ }
    try { return ok(res, await ARENA.getArena()); }
    catch (e) { return fail(res, '擂台数据读取失败：' + e.message, 502); }
  }

  // 每日竞猜（公开只读）：今日题目 + 各选项人数 + 我的竞猜；未揭晓不返回答案
  if (pathname === '/api/quiz' && method === 'GET') {
    try { await QUIZ.ensureSettle(); } catch (e) { /* 结算失败不影响查看 */ }
    const qv = QUIZ.publicView((query && query.get && query.get('name')) || '');
    if (Array.isArray(qv.rank)) {
      const hidden = new Set((db.students || []).filter((x) => x.hidden).map((x) => String(x.name || '').trim()));
      qv.rank = qv.rank.filter((x) => !hidden.has(String(x.name || '').trim()));
    }
    return ok(res, qv);
  }

  // 每日竞猜：往期题目与答题情况（公开，只返回已揭晓的题）
  if (pathname === '/api/quiz/history' && method === 'GET') {
    try {
      const nm = (query && query.get && query.get('name')) || '';
      const lim = (query && query.get && query.get('limit')) || 10;
      const hv = QUIZ.history(nm, lim);
      const hidden = new Set((db.students || []).filter((x) => x.hidden).map((x) => String(x.name || '').trim()));
      if (Array.isArray(hv.list)) {
        hv.list.forEach((x) => { if (Array.isArray(x.winnerNames)) x.winnerNames = x.winnerNames.filter((n) => !hidden.has(String(n).trim())); });
      }
      return ok(res, hv);
    } catch (e) { return fail(res, '读取历史失败：' + e.message, 500); }
  }

  // 每日竞猜下注（公开）：扣分成功后落记录，每生每天一次
  if (pathname === '/api/quiz/bet' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    try { return ok(res, await QUIZ.bet(body)); }
    catch (e) { return fail(res, e.message); }
  }

  // 每日竞猜后台：查看 / 出题 / 删题 / 结算 / 调奖池
  if (pathname === '/api/teacher/quiz/pool' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    body.by = (auth.user && auth.user.name) || '后台';
    try {
      const r = QUIZ.adjustPool(body);
      return ok(res, Object.assign({ message: `奖池已调整：${r.before} → ${r.after} 分` }, r));
    } catch (e) { return fail(res, e.message); }
  }
  // 后台：修改答案（答题中直接改；已结算则撤回旧加分并按新答案重新结算）
  if (pathname === '/api/teacher/quiz/answer' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    body.by = (auth.user && auth.user.name) || '后台';
    try { return ok(res, await QUIZ.changeAnswer(body)); }
    catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quiz' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    return ok(res, QUIZ.teacherView((query && query.get && query.get('date')) || '', (query && query.get && query.get('qid')) || 'q1'));
  }
  if (pathname === '/api/teacher/quiz' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBodyBig(req); } catch (e) { return fail(res, e.message); }
    try {
      if (typeof body.image === 'string' && /^data:/.test(body.image)) body.image = saveQuizImage(body.image);
      body.by = (auth.user && auth.user.name) || '后台';
      return ok(res, QUIZ.saveQuestion(body));
    } catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quiz' && method === 'DELETE') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try { return ok(res, QUIZ.deleteQuestion((query && query.get && query.get('date')) || '', (query && query.get && query.get('qid')) || 'q1')); }
    catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quiz/settle' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { body = {}; }
    try { return ok(res, await QUIZ.settle(body.date || '', body.qid || '')); }
    catch (e) { return fail(res, '结算失败：' + e.message); }
  }

  // ---------------- 擂台 · 心算对决（双人键盘 PK） ----------------
  // 规则：每位选手消耗 2 分参与，先答对 5 题者获胜并获得 4 分；仅在开放时段可开局
  if (pathname === '/api/math/info' && method === 'GET') {
    try {
      const info = mathInfo();
      return ok(res, info);
    } catch (e) { return fail(res, '读取心算对决信息失败：' + e.message, 500); }
  }

  if (pathname === '/api/math/start' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const out = await mathStart(body);
    if (!out.ok) return fail(res, out.error, out.code || 400);
    return ok(res, out.data);
  }

  if (pathname === '/api/math/finish' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const out = await mathFinish(body);
    if (!out.ok) return fail(res, out.error, out.code || 400);
    return ok(res, out.data);
  }

  // 后台：查看 / 保存心算对决设置（参与分、奖励、获胜条件、开放时段、开关）
  if (pathname === '/api/teacher/math' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try { return ok(res, mathInfo()); }
    catch (e) { return fail(res, '读取失败：' + e.message, 500); }
  }
  if (pathname === '/api/teacher/math/config' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    try { return ok(res, mathSaveConfig(body)); }
    catch (e) { return fail(res, e.message); }
  }

  // ---------------- 擂台 · 任务挑战（悬赏挑战） ----------------

  // 学生视角：规则 / 悬赏项目 / 我的挑战 / 挑战榜
  if (pathname === '/api/quest' && method === 'GET') {
    try {
      const nm = (query && query.get && query.get('name')) || '';
      let sc = null;
      if (nm) { try { const cmap = await centerScores(); sc = cmap && cmap.has(nm) ? cmap.get(nm) : null; } catch (e) { sc = null; } }
      const qv = QST.studentView(nm, sc);
      const hidden = new Set((db.students || []).filter((x) => x.hidden).map((x) => String(x.name || '').trim()));
      if (Array.isArray(qv.board)) {
        qv.board = qv.board.filter((x) => !hidden.has(String(x.name || '').trim()))
          .map((x, i) => Object.assign({}, x, { rank: i + 1 }));
      }
      return ok(res, qv);
    } catch (e) { return fail(res, '读取任务挑战失败：' + e.message, 500); }
  }

  // 学生提交挑战（投入 3 / 5 分，进入待判定）
  if (pathname === '/api/quest/submit' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    try { return ok(res, await QST.submit(body)); }
    catch (e) { return fail(res, e.message); }
  }

  // 后台：概览 / 保存配置 / 项目增改删 / 逐个判定
  if (pathname === '/api/teacher/quest' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try { return ok(res, QST.teacherView()); }
    catch (e) { return fail(res, '读取失败：' + e.message, 500); }
  }
  if (pathname === '/api/teacher/quest/config' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    try { return ok(res, QST.saveConfig(body)); }
    catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quest/item' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    body.by = (auth.user && auth.user.name) || '后台';
    try { return ok(res, QST.saveItem(body)); }
    catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quest/item/delete' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    try { return ok(res, QST.deleteItem(String(body.id || ''))); }
    catch (e) { return fail(res, e.message); }
  }
  if (pathname === '/api/teacher/quest/judge' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    body.by = (auth.user && auth.user.name) || '后台';
    try {
      const r = await QST.judge(body);
      const tip = r.ok
        ? (r.gold
          ? '判定通过 · 金色传说 ' + r.mult + ' 倍，' + r.student + ' +' + r.award + ' 分'
          : '判定通过 · ' + r.mult + ' 倍，' + r.student + ' +' + r.award + ' 分')
        : ('已判定失败：' + r.student + ' 本次不加分');
      return ok(res, Object.assign({ message: tip }, r));
    } catch (e) { return fail(res, e.message); }
  }

  // ---------------- 积分夺宝 ----------------

  // 学生视角：本期进度、当前概率、贡献榜、本人保底进度
  if (pathname === '/api/treasure' && method === 'GET') {
    try {
      const tv = await TREASURE.publicView((query && query.get && query.get('name')) || '');
      const hidden = new Set((db.students || []).filter((x) => x.hidden).map((x) => String(x.name || '').trim()));
      if (Array.isArray(tv.board)) {
        tv.board = tv.board.filter((x) => !hidden.has(String(x.name || '').trim()))
          .map((x, i) => Object.assign({}, x, { rank: i + 1 }));
      }
      return ok(res, tv);
    }
    catch (e) { return fail(res, e.message); }
  }

  // 学生夺宝：扣固定积分后按当前概率随机，中奖即结算本期
  if (pathname === '/api/treasure/draw' && method === 'POST') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    try { return ok(res, await TREASURE.draw({ name: s.name })); }
    catch (e) { return fail(res, e.message); }
  }

  // 后台：查看本期状态 / 贡献榜 / 历史
  if (pathname === '/api/teacher/treasure' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try { return ok(res, await TREASURE.teacherView()); }
    catch (e) { return fail(res, e.message); }
  }

  // 后台：保存大奖、消耗、基础概率、每抽递增概率、概率上限、保底次数
  if (pathname === '/api/teacher/treasure' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBodyBig(req); } catch (e) { return fail(res, e.message); }
    try {
      if (typeof body.prizeImage === 'string' && /^data:/.test(body.prizeImage)) {
        body.prizeImage = saveQuizImage(body.prizeImage, 'prize');
      }
      return ok(res, await TREASURE.saveConfig(body));
    } catch (e) { return fail(res, e.message); }
  }

  // 后台：作废本期累计并开启新一期（贡献榜清零，历史保留）
  if (pathname === '/api/teacher/treasure/reset' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    try { return ok(res, await TREASURE.resetRound((auth.user && auth.user.name) || '后台')); }
    catch (e) { return fail(res, e.message); }
  }

  // 公告栏：后台保存，学生积分墙展示
  if (pathname === '/api/teacher/bulletin' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const text = String(body.text || '').slice(0, 2000);
    db.meta.bulletin = text;
    db.meta.bulletinAt = new Date().toISOString();
    save();
    broadcast('bulletin', { text });
    return ok(res, { bulletin: text, updatedAt: db.meta.bulletinAt });
  }

  // 擂台管理口令校验：验证通过后前端才展开结算 / 分组 / 设置面板
  if (pathname === '/api/arena/verify' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const code = String((body && body.code) || '').trim();
    if (!code) return fail(res, '请输入口令');
    if (code !== adminCode()) return fail(res, '口令不正确', 401);
    try {
      const d = await ARENA.getArena();
      return ok(res, {
        week: (d.week && d.week.key) || '',
        last: (d.last && d.last.key) || '',
        config: d.config
      });
    } catch (e) {
      return ok(res, { week: '', last: '', config: null });
    }
  }

  // 擂台重新随机分组（口令校验；已结算的周不允许改）
  if (pathname === '/api/arena/shuffle' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const code = String((body && body.code) || '').trim();
    if (!code) return fail(res, '请输入口令');
    if (code !== adminCode()) return fail(res, '口令不正确', 401);
    try { return ok(res, await ARENA.reshuffle(body)); }
    catch (e) { return fail(res, '分组失败：' + e.message); }
  }

  // 擂台设置：比赛提示 + 胜者/双赢加分值（口令校验后才可改）
  if (pathname === '/api/arena/config' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const code = String((body && body.code) || '').trim();
    if (!code) return fail(res, '请输入口令');
    if (code !== adminCode()) return fail(res, '口令不正确', 401);
    try { return ok(res, await ARENA.setConfig(body)); }
    catch (e) { return fail(res, e.message); }
  }

  // 擂台手动结算：选择结算本周/上一周、是否真的加分、临时分值（口令校验）
  if (pathname === '/api/arena/settle' && method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return fail(res, '参数格式错误'); }
    const code = String((body && body.code) || '').trim();
    if (!code) return fail(res, '请输入口令');
    if (code !== adminCode()) return fail(res, '口令不正确', 401);
    try { return ok(res, await ARENA.settleNow(body)); }
    catch (e) { return fail(res, '结算失败：' + e.message); }
  }

  if (pathname === '/api/shop' && method === 'GET') {
    const list = (db.catalog || [])
      .filter((r) => r && r.active !== false && r.enabled !== false && r.hidden !== true)
      .map((r) => ({ id: r.id, name: r.name, cost: Number(r.cost) || 0, icon: r.icon || '', note: r.note || '' }));
    return ok(res, { list, className: db.meta.className || '', exchangeRate: 10 });
  }

  // 学生墙点击姓名 → 免密进入该学生的兑换商城
  if (pathname === '/api/student/enter' && method === 'POST') {
    if (db.meta.quickEnter === false) {
      return fail(res, '老师已关闭免密进入，请用「学号 + 密码」登录', 403);
    }
    const body = await readBody(req);
    const key = String(body.studentId || '').trim();
    const s = db.students.find((x) => x.id === key || x.sid === key);
    if (!s) return fail(res, '学生不存在', 404);
    const token = createSession(s, 'student');
    return json(res, 200, {
      ok: true,
      data: { id: s.id, name: s.name, sid: s.sid, redirect: '/student.html' }
    }, { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200` });
  }

  // 积分抽奖：最近中奖明细（供积分墙展示）
  if (pathname === '/api/lottery/recent' && method === 'GET') {
    return ok(res, { list: LOTTERY_RECENT.slice(0, 20) });
  }

  // 积分抽奖：奖品与概率（前端展示用，与 drawLotteryPrize 同一张表）
  if (pathname === '/api/lottery/info' && method === 'GET') {
    return ok(res, { cost: 5, minBalance: 105, prizes: LOTTERY_TABLE.map((x) => x.prize) });
  }

  // 积分抽奖：5 分/次，中奖 1/3/5/10/15/20 分（期望 4 分）；需学生登录，净奖励写入积分中心（权威）
  if (pathname === '/api/lottery/draw' && method === 'POST') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    let balVal = null;
    try { const b = await balanceOf(s); balVal = Number(b.value); } catch (e) { balVal = null; }
    if (balVal !== null && Number.isFinite(balVal) && balVal < 105) {
      return fail(res, `积分需满 105 分才能抽奖（保留 100 底分 + 5 分消耗），当前 ${balVal} 分`, 400);
    }
    const prize = drawLotteryPrize();
    const net = prize - 5;
    if (net !== 0) {
      try {
        await centerLogin();
        let r = await centerCall('POST', '/api/manual', {
          student: s.name, points: net,
          reason: `抽奖：中 ${prize} 分（消耗 5 分）`, by: '积分抽奖',
        });
        if (r.status === 401) {
          await centerLogin(true);
          r = await centerCall('POST', '/api/manual', {
            student: s.name, points: net,
            reason: `抽奖：中 ${prize} 分（消耗 5 分）`, by: '积分抽奖',
          });
        }
        if (!r.json || r.json.ok === false) {
          return fail(res, '记录积分失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)), 502);
        }
      } catch (e) {
        return fail(res, '积分中心不可用：' + e.message, 502);
      }
    }
    pushLottery({ student: s.name, prize, net, ts: Date.now() });
    return ok(res, { student: s.name, prize, cost: 5, net });
  }

  // ======================= 学生端 =======================

  // 首次进入：设置密码（需学生登录态）
  if (pathname === '/api/student/set-password' && method === 'POST') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    const body = await readBody(req);
    const pwd = String(body.password || '');
    if (pwd.length < 6) return fail(res, '密码至少 6 位');
    s.salt = crypto.randomBytes(8).toString('hex');
    s.passwordHash = hashPassword(pwd, s.salt);
    s.pwdSet = true;
    try { saveNow(); } catch (e) { return fail(res, '保存失败：' + e.message, 500); }
    return ok(res, { message: '密码已设置' });
  }
  if (pathname === '/api/student/dashboard' && method === 'GET') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    const mk = monthKey();
    const myLogs = db.logs.filter((l) => l.studentId === s.id && !l.hidden);
    const myRedemptions = db.redemptions.filter((r) => r.studentId === s.id);

    // 「本月获得」以积分中心为准（本地 logs 只是镜像，会漏/为 0）
    const mi = await studentMonthInfo(s.name);
    const monthEarned = mi.ok ? mi.earned : myLogs
      .filter((l) => l.points > 0 && monthKey(new Date(l.createdAt)) === mk)
      .reduce((a, l) => a + l.points, 0);
    const monthSpent = myRedemptions
      .filter((r) => r.status === 'done' && monthKey(new Date(r.createdAt)) === mk)
      .reduce((a, r) => a + r.cost, 0);

    const bal = await balanceOf(s);

    return ok(res, {
      student: {
        id: s.id, name: s.name, sid: s.sid, className: s.className,
        combo: s.combo || '', subjects: s.subjects || [], lang: s.lang || '',
        base: s.base, bonus: s.bonus, total: bal.value,
        balanceSource: bal.source,
        frozen: bal.value <= 0,
        streak: ensureStudentStreak(s).streak,
        todayClean: mi.todayVio.length === 0,
        todayViolations: mi.todayVio,
      },
      exchangeMin: EXCHANGE_MIN,
      discipline: disciplineConfig(),
      pwdRequired: pwdRequired(),
      stats: {
        monthEarned, monthSpent,
        redeemCount: myRedemptions.filter((r) => r.status === 'done').length,
        validCount: myRedemptions.filter((r) => r.status === 'done').length
      },
      catalog: db.catalog.filter((r) => r.enabled).map((r) => rewardState(s, r, bal.value)),
      logs: myLogs.slice(0, 30),
      redemptions: myRedemptions.slice(0, 20),
      notice: db.meta.notice
    });
  }

  // 学生进入时的 AI 祝福（一句话，20~30 字，结合本周表现）；?force=1 换一句
  if (pathname === '/api/student/blessing' && method === 'GET') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const force = String((query && query.get && query.get('force')) || '') === '1';
    try {
      const r = await buildBlessing(auth.user, force);
      return ok(res, r);
    } catch (e) {
      return ok(res, { text: fallbackBlessing(auth.user.name), source: 'fallback' });
    }
  }

  // 学生积分详情（完整明细，代理积分中心）：分类汇总 + 按日期分组的时间线
  if (pathname === '/api/student/points-detail' && method === 'GET') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    const rq = String((query && query.get && query.get('range')) || 'all');
    const range = ['all', '7d', '30d', '90d'].indexOf(rq) >= 0 ? rq : 'all';
    const q1 = '/api/student?name=' + encodeURIComponent(s.name) + '&range=' + range;
    try {
      await centerLogin();
      let r = await centerCall('GET', q1);
      if (r.status === 401) { await centerLogin(true); r = await centerCall('GET', q1); }
      if (!r.json || r.json.ok === false) {
        const msg = (r.json && r.json.error) || r.text || ('HTTP ' + r.status);
        return fail(res, '读取积分明细失败：' + msg, 502);
      }
      // 类别元数据（名称/图标/是否计分）
      let cats = [];
      try {
        let cf = await centerCall('GET', '/api/config');
        if (cf.status === 401) { await centerLogin(true); cf = await centerCall('GET', '/api/config'); }
        if (cf.json && cf.json.ok && cf.json.config && Array.isArray(cf.json.config.categories)) {
          cats = cf.json.config.categories.map((c) => ({
            key: c.key, name: c.name, icon: c.icon, enabled: c.enabled !== false,
          }));
        }
      } catch (e) { /* 类别名拿不到就退回 key */ }
      const st = r.json.student || {};
      return ok(res, {
        student: {
          name: st.name, total: st.total, byCat: st.byCat || {},
          eventCount: st.eventCount, class: st.class, classes: st.classes,
        },
        categories: cats,
        groups: r.json.groups || {},
        range: r.json.range || {},
      });
    } catch (e) {
      return fail(res, '积分中心不可用：' + e.message, 502);
    }
  }

  if (pathname === '/api/student/redeem' && method === 'POST') {
    const auth = requireRole(req, res, 'student');
    if (!auth) return;
    const s = auth.user;
    const body = await readBody(req);
    // 密码系统开关：db.meta.pwdDisabled = true 时学生端全部免验证（可随时恢复）
    if (pwdRequired()) {
      if (s.pwdSet !== true) return fail(res, '请先在「设置密码」页设置密码后再兑换', 403);
      const pwd = String(body.password || '');
      if (!pwd) return fail(res, '请输入密码确认兑换');
      if (hashPassword(pwd, s.salt) !== s.passwordHash) return fail(res, '密码错误，未扣除积分', 401);
    }
    const reward = db.catalog.find((r) => r.id === body.rewardId);
    if (!reward) return fail(res, '奖励不存在');
    try {
      const redemption = await redeemFor(s, reward, s.name, false);
      return ok(res, {
        message: `已提交兑换申请，等待老师批准：${reward.name}`,
        balance: total(s),
        balanceSource: redemption.balanceSource,
        redemption,
      });
    } catch (e) {
      return fail(res, e.message, e.code === 503 ? 503 : 400);
    }
  }

  // ======================= 教师端 =======================
  if (pathname === '/api/teacher/overview' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;

    const today = dateKey();
    const cmap = await centerScores().catch(() => null);   // 余额口径以积分中心为准
    const balOf = (s) => (cmap && cmap.has(String(s.name || '').trim())
      ? cmap.get(String(s.name || '').trim())
      : total(s));
    const showAll = String((query && query.get && query.get('all')) || '') === '1';
    const students = db.students.filter((s) => showAll || !s.hidden).map((s) => {
      const rs = db.redemptions.filter((r) => r.studentId === s.id && r.status === 'done');
      return {
        id: s.id, sid: s.sid, name: s.name, className: s.className,
        combo: s.combo || '', subjects: s.subjects || [], lang: s.lang || '',
        base: s.base, bonus: s.bonus, total: balOf(s),
        balanceSource: cmap && cmap.has(String(s.name || '').trim()) ? 'center' : 'local',
        redeemCount: rs.length,
        redeemCost: rs.reduce((a, r) => a + r.cost, 0),
        hidden: !!s.hidden, hiddenAt: s.hiddenAt || '',
        weekEarned: db.logs.filter((l) => l.studentId === s.id && !l.hidden && l.points > 0 && weekKey(new Date(l.createdAt)) === weekKey()).reduce((a, l) => a + l.points, 0)
      };
    }).sort((a, b) => b.total - a.total);

    const todayLogs = db.logs.filter((l) => l.studentId && dateKey(new Date(l.createdAt)) === today).slice(0, 40);
    const nameOf = (id) => (db.students.find((s) => s.id === id) || {}).name || '—';

    const sum = students.reduce((a, s) => a + s.total, 0);
    return ok(res, {
      meta: db.meta,
      config: {
        dailyBonusCap: db.config.dailyBonusCap,
        discipline: disciplineConfig(),
        disciplineSettledDay: db.meta.disciplineSettledDay || '',
        exchangeMin: EXCHANGE_MIN
      },
      stats: {
        studentCount: students.length,
        classTotal: sum,
        average: students.length ? Math.round(sum / students.length * 10) / 10 : 0,
        todayRedeems: db.redemptions.filter((r) => dateKey(new Date(r.createdAt)) === today && r.status === 'done').length,
        todayAdjusts: todayLogs.filter((l) => l.type === 'add' || l.type === 'deduct').length,
        frozenCount: students.filter((s) => s.total < EXCHANGE_MIN).length
      },
      students,
      ranking: students.slice(0, 8),
      todayLogs: todayLogs.map((l) => ({ ...l, studentName: nameOf(l.studentId) })),
      recentRedemptions: db.redemptions.slice(0, 8).map((r) => ({ ...r, studentName: nameOf(r.studentId) })),
      pendingRedemptions: db.redemptions.filter((r) => r.status === 'pending').slice(0, 20).map((r) => ({ ...r, studentName: nameOf(r.studentId) }))
    });
  }

  if (pathname === '/api/teacher/students' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const cmap = await centerScores().catch(() => null);
    // 默认只列未删除学生；?all=1 连同已删除的一起返回（后台用于恢复）
    const showAll = String((query && query.get && query.get('all')) || '') === '1';
    const list = db.students.filter((s) => showAll || !s.hidden);
    return ok(res, list.map((s) => {
      const k = String(s.name || '').trim();
      const hit = cmap && cmap.has(k);
      return {
        id: s.id, sid: s.sid, name: s.name, className: s.className,
        combo: s.combo || '', subjects: s.subjects || [], lang: s.lang || '',
        base: s.base, bonus: s.bonus, total: hit ? cmap.get(k) : total(s),
        balanceSource: hit ? 'center' : 'local',
        hidden: !!s.hidden, hiddenAt: s.hiddenAt || ''
      };
    }));
  }

  // 学生详情
  const detailMatch = pathname.match(/^\/api\/teacher\/student\/([\w-]+)$/);
  if (detailMatch && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const s = db.students.find((x) => x.id === detailMatch[1]);
    if (!s) return fail(res, '学生不存在', 404);

    const logs = db.logs.filter((l) => l.studentId === s.id);
    const redemptions = db.redemptions.filter((r) => r.studentId === s.id);
    const byReward = {};
    redemptions.filter((r) => r.status === 'done').forEach((r) => {
      byReward[r.rewardName] = byReward[r.rewardName] || { name: r.rewardName, count: 0, cost: 0, lastAt: r.createdAt };
      byReward[r.rewardName].count++;
      byReward[r.rewardName].cost += r.cost;
      if (new Date(r.createdAt) > new Date(byReward[r.rewardName].lastAt)) byReward[r.rewardName].lastAt = r.createdAt;
    });

    const cb = await balanceOf(s);
    return ok(res, {
      student: {
        id: s.id, sid: s.sid, name: s.name, className: s.className,
        combo: s.combo || '', subjects: s.subjects || [], lang: s.lang || '',
        base: s.base, bonus: s.bonus, total: cb.value, frozen: cb.value <= 0,
        balanceSource: cb.source,
        streak: ensureStudentStreak(s).streak
      },
      todayAdded: todayPositive(s.id),
      dailyCap: db.config.dailyBonusCap,
      exchangeMin: EXCHANGE_MIN,
      discipline: disciplineConfig(),
      logs: logs.slice(0, 60),
      redemptions: redemptions.slice(0, 60),
      summaryByReward: Object.values(byReward).sort((a, b) => b.count - a.count),
      presets: guidePresets()
    });
  }

  // 加减分
  if (pathname === '/api/teacher/adjust' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const s = db.students.find((x) => x.id === body.studentId);
    if (!s) return fail(res, '学生不存在', 404);

    let points = Math.round(Number(body.points));
    const reason = String(body.reason || '').trim();
    if (!Number.isFinite(points) || points === 0) return fail(res, '请输入有效的分值');
    if (!reason) return fail(res, '请填写加减分事由');

    const gp = guidePresets();
    const preset = [...gp.add, ...gp.deduct,
      ...(db.config.addPresets || []), ...(db.config.deductPresets || [])]
      .find((p) => p.id === body.presetId);
    const exempt = body.exempt != null ? !!body.exempt : !!(preset && preset.exemptCap);

    if (points > 0) {
      const cap = db.config.dailyBonusCap || 40;
      const used = todayPositive(s.id, (l) => !l.exempt);
      if (!exempt && used + points > cap && !body.override) {
        return fail(res,
          `超出个人单日加分上限：${s.name} 今天已加 ${used} 分，个人上限 ${cap} 分。` +
          `这个上限只限制今天还能加多少，不影响总分继续累计。确需加分可勾选「特批」后再提交`, 409);
      }
      if (preset && preset.dailyCap) {
        const usedPreset = todayPositive(s.id, (l) => l.presetId === preset.id);
        if (usedPreset + points > preset.dailyCap && !body.override) {
          return fail(res, `「${preset.name}」单日上限 ${preset.dailyCap} 分，今日已加 ${usedPreset} 分`, 409);
        }
      }
      if (preset && preset.weeklyTimes) {
        const times = countThisWeek(s.id, preset.id);
        if (times >= preset.weeklyTimes && !body.override) {
          return fail(res, `「${preset.name}」每周最多计 ${preset.weeklyTimes} 次，本周已计 ${times} 次`, 409);
        }
      }
    }

    const applied = applyPoints(s, points);
    if (applied === 0) return fail(res, '该学生积分已为 0，无法继续扣分');

    // 违纪扣分 → 连续无违纪天数立即清零，重新计算
    if (applied < 0) ensureStudentStreak(s).streak = 0;

    const at = new Date().toISOString();
    db.logs.unshift({
      id: uid('l'), studentId: s.id,
      type: applied > 0 ? 'add' : 'deduct', points: applied,
      reason, category: body.category || (preset ? preset.cat : (applied > 0 ? '手动加分' : '手动扣分')),
      presetId: preset ? preset.id : null, exempt,
      operator: auth.user.name, createdAt: at
    });
    save();
    broadcast('adjust', {
      studentId: s.id, studentName: s.name, points: applied,
      reason, total: total(s), operator: auth.user.name
    });

    return ok(res, {
      message: `${s.name} ${applied > 0 ? '加' : '扣'} ${Math.abs(applied)} 分`,
      applied, student: { id: s.id, name: s.name, base: s.base, bonus: s.bonus, total: total(s) },
      clamped: applied !== points
    });
  }

  // 加减分记录（可筛选）
  if (pathname === '/api/teacher/logs' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const range = query.get('range') || 'all';
    const type = query.get('type') || 'all';
    const kw = String(query.get('q') || '').trim().toLowerCase();
    const now = new Date();
    const nameOf = (id) => (id ? ((db.students.find((s) => s.id === id) || {}).name || '已删除学生') : '系统');
    const sidOf = (id) => (id ? ((db.students.find((s) => s.id === id) || {}).sid || '—') : '—');

    let list = db.logs.filter((l) => !l.hidden).filter((l) => {
      if (range === 'today') return dateKey(new Date(l.createdAt)) === dateKey(now);
      if (range === 'week') return weekKey(new Date(l.createdAt)) === weekKey(now);
      if (range === 'month') return monthKey(new Date(l.createdAt)) === monthKey(now);
      return true;
    }).filter((l) => {
      if (type === 'add') return l.type === 'add';
      if (type === 'deduct') return l.type === 'deduct';
      if (type === 'redeem') return l.type === 'redeem' || l.type === 'refund';
      if (type === 'system') return l.type === 'system';
      return true;
    });

    if (kw) {
      list = list.filter((l) => nameOf(l.studentId).toLowerCase().includes(kw) ||
        sidOf(l.studentId).includes(kw) || String(l.reason || '').toLowerCase().includes(kw));
    }

    const mapped = list.slice(0, 400).map((l) => ({
      ...l,
      studentName: nameOf(l.studentId),
      sid: sidOf(l.studentId),
      deletable: l.type === 'add' || l.type === 'deduct'
    }));

    return ok(res, {
      list: mapped,
      total: list.length,
      stats: {
        addCount: list.filter((l) => l.type === 'add').length,
        addPoints: list.filter((l) => l.type === 'add').reduce((a, l) => a + l.points, 0),
        deductCount: list.filter((l) => l.type === 'deduct').length,
        deductPoints: list.filter((l) => l.type === 'deduct').reduce((a, l) => a + Math.abs(l.points), 0)
      }
    });
  }

  // 删除一条加分/扣分记录（同时回退对应积分）
  const delLogMatch = pathname.match(/^\/api\/teacher\/log\/([\w-]+)$/);
  if (delLogMatch && method === 'DELETE') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const idx = db.logs.findIndex((x) => x.id === delLogMatch[1]);
    if (idx < 0) return fail(res, '记录不存在或已被删除', 404);
    const log = db.logs[idx];
    if (log.type !== 'add' && log.type !== 'deduct') {
      return fail(res, '只有加分 / 扣分记录可以删除；兑换与退回记录请到「兑换记录」中撤销');
    }
    const s = db.students.find((x) => x.id === log.studentId);
    if (!s) return fail(res, '该记录对应的学生不存在', 404);

    const { reverted, complete } = revertPoints(s, log.points);
    db.logs.splice(idx, 1);
    db.logs.unshift({
      id: uid('l'), studentId: s.id, type: 'system', points: 0,
      reason: `删除${log.points > 0 ? '加分' : '扣分'}记录：${log.reason}（原 ${log.points > 0 ? '+' : ''}${log.points} 分）`,
      category: '记录删除', operator: auth.user.name, createdAt: new Date().toISOString()
    });
    save();
    broadcast('log-delete', {
      studentId: s.id, studentName: s.name, points: log.points,
      reason: log.reason, total: total(s), operator: auth.user.name
    });

    const msg = complete
      ? `已删除记录，${s.name} 的积分${log.points > 0 ? '扣回' : '补回'} ${reverted} 分，当前 ${total(s)} 分`
      : (reverted === 0
        ? `记录已删除，但该学生当前积分为 ${total(s)} 分，无法${log.points > 0 ? '扣回' : '补回'}原记录的 ${Math.abs(log.points)} 分`
        : `记录已删除，但该学生积分不足，仅${log.points > 0 ? '扣回' : '补回'} ${reverted} 分（原记录 ${log.points > 0 ? '+' : ''}${log.points} 分），当前 ${total(s)} 分`);
    return ok(res, { message: msg, reverted, complete, total: total(s), studentId: s.id, studentName: s.name });
  }

  // 兑换记录
  // 导师代学生兑换：直接算批准（approved=true）
  if (pathname === '/api/teacher/redeem' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const s = db.students.find((x) => x.id === body.studentId);
    if (!s) return fail(res, '学生不存在', 404);
    const reward = db.catalog.find((r) => r.id === body.rewardId);
    if (!reward) return fail(res, '奖励不存在');
    try {
      const actor = String(body.operator || '').trim() || auth.user.name;
      const redemption = await redeemFor(s, reward, actor, true);
      return ok(res, {
        message: `已为 ${s.name} 兑换「${reward.name}」并直接批准`,
        balance: total(s),
        redemption,
      });
    } catch (e) {
      return fail(res, e.message, e.code === 503 ? 503 : 400);
    }
  }

  // 代兑换（自定义）：导师可临时指定物品名与消耗积分，不走奖项目录
  if (pathname === '/api/teacher/redeem-custom' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const s = db.students.find((x) => x.id === body.studentId);
    if (!s) return fail(res, '学生不存在', 404);
    const itemName = String(body.name || '').trim().slice(0, 40);
    const cost = Math.round(Number(body.cost));
    if (!itemName) return fail(res, '请填写兑换物品名称');
    if (!Number.isFinite(cost) || cost <= 0) return fail(res, '消耗积分需大于 0');
    if (cost > 1000000) return fail(res, '消耗积分过大');

    try {
      const bal = await balanceOf(s);
      const need = cost + EXCHANGE_MIN;
      if (bal.value < need) {
        return fail(res, `积分不足：兑换后需保留 ${EXCHANGE_MIN} 底分，当前 ${bal.value} 分，最多可用 ${Math.max(0, bal.value - EXCHANGE_MIN)} 分`);
      }
      const mi = await studentMonthInfo(s.name);
      if (mi.ok && mi.todayVio.length) {
        return fail(res, `今天有违纪记录（${mi.todayVio[0]}），明天才能兑换`);
      }
      const actor = String(body.operator || '').trim() || auth.user.name;
      try {
        await centerAdjust(s.name, -cost, `代兑换「${itemName}」`, 'redeem:custom', actor);
      } catch (e) {
        const err = new Error('积分中心未连接，暂不能兑换（' + e.message + '）');
        err.code = 503;
        throw err;
      }
      const at = new Date().toISOString();
      const redemption = {
        id: uid('r'), studentId: s.id, rewardId: 'custom', rewardName: itemName,
        cost, yuan: Math.round((cost / 10) * 100) / 100,
        fromBonus: cost, fromBase: 0, status: 'done',
        operator: actor, createdAt: at, balanceSource: bal.source,
        approver: actor, approved: true, approvedAt: at,
        custom: true, note: String(body.note || '').trim().slice(0, 100)
      };
      db.redemptions.unshift(redemption);
      db.logs.unshift({
        id: uid('l'), studentId: s.id, type: 'redeem', points: -cost,
        reason: `代兑换「${itemName}」（自定义 · ${actor}）`,
        category: '积分兑换', operator: actor, createdAt: at,
      });
      save();
      broadcast('redeem', { studentId: s.id, studentName: s.name, rewardName: itemName, cost, approved: true, custom: true });
      return ok(res, {
        message: `已为 ${s.name} 代兑换「${itemName}」，扣 ${cost} 分`,
        redemption,
      });
    } catch (e) {
      return fail(res, e.message, e.code === 503 ? 503 : 400);
    }
  }

  if (pathname === '/api/teacher/redemptions' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const range = query.get('range') || 'all';
    const now = new Date();
    const list = db.redemptions.filter((r) => {
      if (range === 'today') return dateKey(new Date(r.createdAt)) === dateKey(now);
      if (range === 'week') return weekKey(new Date(r.createdAt)) === weekKey(now);
      if (range === 'month') return monthKey(new Date(r.createdAt)) === monthKey(now);
      return true;
    }).map((r) => {
      const s = db.students.find((x) => x.id === r.studentId);
      return { ...r, studentName: s ? s.name : '已删除', sid: s ? s.sid : '—' };
    });

    const byReward = {};
    const byStudent = {};
    list.filter((r) => r.status === 'done').forEach((r) => {
      byReward[r.rewardName] = byReward[r.rewardName] || { name: r.rewardName, count: 0, cost: 0 };
      byReward[r.rewardName].count++;
      byReward[r.rewardName].cost += r.cost;
      byStudent[r.studentName] = byStudent[r.studentName] || { name: r.studentName, studentId: r.studentId, count: 0, cost: 0 };
      byStudent[r.studentName].count++;
      byStudent[r.studentName].cost += r.cost;
    });

    return ok(res, {
      list,
      summaryByReward: Object.values(byReward).sort((a, b) => b.count - a.count),
      summaryByStudent: Object.values(byStudent).sort((a, b) => b.count - a.count),
      totalCount: list.filter((r) => r.status === 'done').length,
      totalCost: list.filter((r) => r.status === 'done').reduce((a, r) => a + r.cost, 0)
    });
  }

  // 批准兑换（pending → done）。body.operator 可指定真实操作导师（8765 代理场景），否则用当前登录账号
  const approveMatch = pathname.match(/^\/api\/teacher\/redemption\/([\w-]+)\/approve$/);
  if (approveMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const actor = String(body.operator || '').trim() || auth.user.name;
    const r = db.redemptions.find((x) => x.id === approveMatch[1]);
    if (!r) return fail(res, '兑换记录不存在', 404);
    if (r.status !== 'pending') return fail(res, r.status === 'done' ? '该记录已批准' : '该记录已处理');
    r.status = 'done';
    r.approved = true;
    r.approver = actor;
    r.approvedAt = new Date().toISOString();
    const s = db.students.find((x) => x.id === r.studentId);
    db.logs.unshift({
      id: uid('l'), studentId: r.studentId, type: 'redeem', points: 0,
      reason: `批准兑换「${r.rewardName}」`, category: '积分兑换',
      operator: actor, createdAt: new Date().toISOString(),
    });
    save();
    broadcast('redeem', { studentId: r.studentId, studentName: s ? s.name : '', rewardName: r.rewardName, approved: true });
    return ok(res, { message: '已批准', redemption: r });
  }

  // 拒绝兑换（pending → rejected，退回已扣积分）。body.operator 可指定真实操作导师
  const rejectMatch = pathname.match(/^\/api\/teacher\/redemption\/([\w-]+)\/reject$/);
  if (rejectMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const actor = String(body.operator || '').trim() || auth.user.name;
    const r = db.redemptions.find((x) => x.id === rejectMatch[1]);
    if (!r) return fail(res, '兑换记录不存在', 404);
    if (r.status !== 'pending') return fail(res, r.status === 'rejected' ? '该记录已拒绝' : '该记录已处理');
    const s = db.students.find((x) => x.id === r.studentId);
    if (!s) return fail(res, '学生不存在', 404);
    try {
      await centerAdjust(s.name, r.cost, `退回兑换「${r.rewardName}」`, r.id, actor);
    } catch (e) {
      return fail(res, '积分中心未连接，暂不能退回（' + e.message + '）', 503);
    }
    r.status = 'rejected';
    r.approved = false;
    r.approver = actor;
    r.rejectedAt = new Date().toISOString();
    db.logs.unshift({
      id: uid('l'), studentId: s.id, type: 'refund', points: r.cost,
      reason: `拒绝兑换「${r.rewardName}」，积分退回`, category: '积分兑换',
      operator: actor, createdAt: new Date().toISOString(),
    });
    save();
    broadcast('redeem', { studentId: s.id, studentName: s.name, rewardName: r.rewardName, approved: false });
    return ok(res, { message: '已拒绝并退回积分', redemption: r });
  }

  // 撤销兑换（退还积分）。body.operator 可指定真实操作导师
  const cancelMatch = pathname.match(/^\/api\/teacher\/redemption\/([\w-]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const actor = String(body.operator || '').trim() || auth.user.name;
    const r = db.redemptions.find((x) => x.id === cancelMatch[1]);
    if (!r) return fail(res, '兑换记录不存在', 404);
    if (r.status !== 'done') return fail(res, '该记录已撤销');
    const s = db.students.find((x) => x.id === r.studentId);
    if (!s) return fail(res, '学生不存在', 404);

    // 权威账本在积分中心：退回要写积分中心，不能只改本地镜像
    try {
      await centerAdjust(s.name, r.cost, `撤销兑换「${r.rewardName}」退回`, r.id, actor);
    } catch (e) {
      return fail(res, '积分中心未连接，暂不能退回（' + e.message + '）', 503);
    }
    s.base = Math.min(100, s.base + (r.fromBase || 0));
    r.status = 'cancelled';
    r.cancelledAt = new Date().toISOString();
    r.cancelledBy = actor;

    db.logs.unshift({
      id: uid('l'), studentId: s.id, type: 'refund', points: r.cost,
      reason: `撤销兑换「${r.rewardName}」，积分退回`, category: '积分兑换',
      operator: actor, createdAt: new Date().toISOString()
    });
    save();
    broadcast('cancel', { studentId: s.id, studentName: s.name, rewardName: r.rewardName });
    return ok(res, { message: '已撤销并退还积分', total: total(s) });
  }

  // 手动重置基础分（系统不再每月自动执行，仅在教师主动点击时生效）
  if (pathname === '/api/teacher/reset-base' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const targets = body.studentId
      ? db.students.filter((s) => s.id === body.studentId)
      : db.students;
    if (!targets.length) return fail(res, '未找到学生', 404);

    let changed = 0;
    targets.forEach((s) => {
      if (s.base !== 100) { s.base = 100; changed++; }
    });
    db.logs.unshift({
      id: uid('l'), studentId: body.studentId || null, type: 'system', points: 0,
      reason: `基础分手动重置为 100 分（${changed} 人）`, category: '系统',
      operator: auth.user.name, createdAt: new Date().toISOString()
    });
    save();
    broadcast('reset', { changed });
    return ok(res, { message: `已重置 ${changed} 名学生基础分`, changed });
  }

  // 学生墙设置（免密进入开关 / 系统显示名称）
  if (pathname === '/api/teacher/settings' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    if (typeof body.quickEnter === 'boolean') db.meta.quickEnter = body.quickEnter;
    if (typeof body.notice === 'string') db.meta.notice = body.notice.trim();

    let renamed = false;
    if (typeof body.className === 'string') {
      const name = body.className.trim().replace(/\s+/g, ' ');
      if (!name) return fail(res, '名称不能为空');
      if (name.length > 20) return fail(res, '名称最多 20 个字');
      if (name !== db.meta.className) {
        db.meta.className = name;
        // 学生、教师记录里的班级名一并同步，避免各页面显示不一致
        for (const s of db.students) s.className = name;
        for (const t of db.teachers) t.className = name;
        renamed = true;
      }
    }

    // 访问地址（用于启动窗口与说明展示，例如 192.168.110.120）
    if (typeof body.domain === 'string') {
      const domain = body.domain.trim()
        .replace(/^https?:\/\//i, '').replace(/\/+$/, '').replace(/\s+/g, '');
      if (domain.length > 60) return fail(res, '访问地址过长');
      db.meta.domain = domain;
    }

    save();
    broadcast('settings', { quickEnter: db.meta.quickEnter, className: db.meta.className });

    const msg = renamed
      ? `名称已改为「${db.meta.className}」`
      : db.meta.quickEnter ? '已开启学生墙免密进入' : '已关闭免密进入，学生需用密码登录';
    return ok(res, {
      message: msg, renamed,
      quickEnter: db.meta.quickEnter, className: db.meta.className || '',
      domain: db.meta.domain || '',
      notice: db.meta.notice || ''
    });
  }

  // 每日纪律奖励（当天无违纪扣分 → 次日自动加分）
  if (pathname === '/api/teacher/discipline' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    return ok(res, { ...disciplineConfig(), settledDay: db.meta.disciplineSettledDay || '' });
  }
  if (pathname === '/api/teacher/discipline' && method === 'PUT') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const points = Number(body.points);
    if (!Number.isFinite(points) || points < 0 || points > 100) {
      return fail(res, '日常奖励分值需在 0 ~ 100 之间');
    }
    const cur = db.config.discipline || {};
    const curSt = cur.streak || {};
    const stIn = body.streak || {};
    const every = clampInt(stIn.every != null ? stIn.every : curSt.every, 1, 60, STREAK_DEFAULTS.every);
    const firstBonus = clampInt(stIn.firstBonus != null ? stIn.firstBonus : curSt.firstBonus, 0, 200, STREAK_DEFAULTS.firstBonus);
    const bonus = clampInt(stIn.bonus != null ? stIn.bonus : curSt.bonus, 0, 200, STREAK_DEFAULTS.bonus);
    const cap = clampInt(stIn.cap != null ? stIn.cap : curSt.cap, 0, 200, STREAK_DEFAULTS.cap);

    db.config.discipline = {
      enabled: body.enabled !== false,
      points: Math.round(points),
      skipSunday: body.skipSunday !== false,
      streak: {
        enabled: (stIn.enabled != null ? stIn.enabled : curSt.enabled) !== false,
        every, firstBonus, bonus, cap
      }
    };
    db.meta.rev = (db.meta.rev || 0) + 1;
    save();
    broadcast('settings', { discipline: db.config.discipline });
    const cfg = disciplineConfig();
    return ok(res, {
      message: `已保存：每天无违纪扣分次日 +${cfg.points} 分${cfg.skipSunday ? '（周日不发）' : ''}；` +
        `连续 ${cfg.streak.every} 天 +${cfg.streak.firstBonus} 分，之后每 ${cfg.streak.every} 天 +${cfg.streak.bonus} 分（上限 ${cfg.streak.cap} 分）`,
      ...cfg
    });
  }

  // 立即结算昨天的纪律奖励（一般无需手动）
  if (pathname === '/api/teacher/discipline/settle' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const today = dateKey();
    const day = shiftDayKey(today, -1);
    const n = settleDisciplineDay(day);
    db.meta.disciplineSettledDay = day;
    if (n) db.meta.rev = (db.meta.rev || 0) + 1;
    save();
    if (n) broadcast('adjust', { system: 'discipline', count: n });
    return ok(res, { message: n ? `已为 ${n} 名学生补发 ${day} 的纪律奖励` : `${day} 没有符合条件的学生（或已结算）`, count: n, day });
  }

  // 多端在线终端（教师端「多端同步」面板）
  if (pathname === '/api/teacher/clients' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const devices = [];
    let idx = 0;
    for (const [, info] of sseClients) {
      idx++;
      let who = '访客（积分墙）';
      if (info.role === 'teacher') {
        const t = db.teachers.find((x) => x.id === info.uid);
        who = (t ? t.name : '教师') + ' · 教师端';
      } else if (info.role === 'student') {
        const s = db.students.find((x) => x.id === info.uid);
        who = (s ? s.name : '学生') + ' · 学生端';
      } else if (info.role === 'student-access') {
        who = '学生端统一账号';
      }
      devices.push({
        id: 'd' + idx,
        role: info.role,
        who,
        device: describeUA(info.ua),
        ip: info.ip,
        since: new Date(info.since).toISOString(),
        last: new Date(info.last).toISOString(),
        current: !!info.token && info.token === auth.sess.token
      });
    }
    devices.sort((a, b) => new Date(b.last) - new Date(a.last));
    return ok(res, {
      online: devices.length,
      devices,
      rev: db.meta.rev || 0,
      updatedAt: db.meta.updatedAt || '',
      serverTime: new Date().toISOString()
    });
  }

  // 奖励目录维护
  // 加分项 / 扣分说明：积分墙展示用，后台可编辑
  if (pathname === '/api/teacher/guide' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    ensureGuide();
    const g = db.meta.guide || {};
    return ok(res, {
      add: { ...(g.add || {}), text: guideToText(g.add) },
      deduct: { ...(g.deduct || {}), text: guideToText(g.deduct) }
    });
  }
  if (pathname === '/api/teacher/guide' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    ensureGuide();
    let changed = 0;
    ['add', 'deduct'].forEach((k) => {
      const raw = body[k];
      if (raw == null) return;
      const text = typeof raw === 'string' ? raw : String(raw.text || '');
      const title = (typeof raw === 'object' && raw.title) ? String(raw.title).trim() : '';
      const parsed = parseGuideText(text, title || (DEFAULT_GUIDE[k] || {}).title);
      if (!parsed.items.length) return;
      db.meta.guide[k] = {
        title: parsed.title || (DEFAULT_GUIDE[k] || {}).title,
        intro: parsed.intro,
        items: parsed.items
      };
      changed++;
    });
    if (!changed) return fail(res, '没有可保存的内容');
    save();
    broadcast('guide', {});
    return ok(res, { message: '说明已更新，积分墙即时生效' });
  }

  if (pathname === '/api/teacher/catalog' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    return ok(res, db.catalog);
  }
  const catMatch = pathname.match(/^\/api\/teacher\/catalog\/([\w-]+)$/);
  if (catMatch && method === 'PUT') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const r = db.catalog.find((x) => x.id === catMatch[1]);
    if (!r) return fail(res, '奖励不存在', 404);
    const body = await readBody(req);
    if (body.cost != null) {
      const cost = Math.round(Number(body.cost));
      if (!Number.isFinite(cost) || cost < 0) return fail(res, '积分值无效');
      r.cost = cost;
    }
    if (body.name != null) r.name = String(body.name).trim() || r.name;
    if (body.note != null) r.note = String(body.note);
    if (body.enabled != null) r.enabled = !!body.enabled;
    if (body.limitCount != null) r.limitCount = Math.max(0, Math.round(Number(body.limitCount)) || 0);
    save();
    broadcast('catalog', { id: r.id });
    return ok(res, r);
  }

  // 新增奖励
  if (pathname === '/api/teacher/catalog' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const cost = Math.round(Number(body.cost));
    if (!name) return fail(res, '请填写奖励名称');
    if (!Number.isFinite(cost) || cost <= 0) return fail(res, '积分值需大于 0');
    const limitTypes = ['day', 'week', 'month', 'total', 'none'];
    const item = {
      id: uid('rw'),
      name,
      cost,
      icon: String(body.icon || '🎁').slice(0, 4),
      note: String(body.note || '').trim(),
      limitType: limitTypes.includes(body.limitType) ? body.limitType : 'none',
      limitCount: Math.max(0, Math.round(Number(body.limitCount)) || 0),
      enabled: body.enabled === undefined ? true : !!body.enabled,
    };
    db.catalog.push(item);
    save();
    broadcast('catalog', { id: item.id });
    return ok(res, item);
  }

  // 删除奖励（有兑换记录时软删除：停用；无记录时物理删除）
  const catDelMatch = pathname.match(/^\/api\/teacher\/catalog\/([\w-]+)$/);
  if (catDelMatch && method === 'DELETE') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const id = catDelMatch[1];
    const idx = db.catalog.findIndex((x) => x.id === id);
    if (idx < 0) return fail(res, '奖励不存在', 404);
    const used = (db.redemptions || []).some((x) => x.rewardId === id);
    if (used) {
      db.catalog[idx].enabled = false;
      save();
      broadcast('catalog', { id });
      return ok(res, { id, disabled: true, message: '该奖励已有兑换记录，已停用（保留历史，不删除）' });
    }
    db.catalog.splice(idx, 1);
    save();
    broadcast('catalog', { id, deleted: true });
    return ok(res, { id, deleted: true });
  }

  // 新增学生
  if (pathname === '/api/teacher/students' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const sid = String(body.sid || '').trim();
    if (!name || !sid) return fail(res, '请填写姓名和学号');
    if (db.students.some((s) => s.sid === sid || s.username === sid)) return fail(res, '学号已存在');

    const salt = crypto.randomBytes(8).toString('hex');
    const initRaw = body.initPoints == null || body.initPoints === '' ? 100 : Number(body.initPoints);
    const init = Math.round(initRaw);
    if (!Number.isFinite(init) || init < 0 || init > 10000) return fail(res, '初始积分需在 0 ~ 10000 之间');
    const s = {
      id: uid('s'), sid, name, username: sid,
      passwordHash: hashPassword(body.password || require('../lib/local-secrets')('student'), salt), salt,
      className: body.className || db.meta.className || '',
      subjects: Array.isArray(body.subjects) ? body.subjects : [],
      combo: String(body.combo || '').trim(),
      lang: String(body.lang || '').trim(),
      base: init, bonus: 0, frozen: false, createdAt: new Date().toISOString(),
      initPoints: init, initBy: (auth.user && auth.user.name) || '后台'
    };
    db.students.push(s);
    save();
    broadcast('student', { id: s.id });

    // 初始积分：积分中心底分 100，非 100 时按差值写手工记录（单条 ≤100，自动拆分）
    const delta = init - 100;
    let pointsApplied = false;
    let warn = '';
    if (delta !== 0) {
      let scores = null;
      try { scores = await centerScores(); } catch (e) { scores = null; }
      if (scores && scores.has(name)) {
        warn = '该生在积分中心已有积分记录，未写入初始积分';
      } else {
        let left = Math.abs(delta);
        const sign = delta > 0 ? 1 : -1;
        try {
          while (left > 0) {
            const step = Math.min(100, left);
            await centerAdjust(name, sign * step,
              `初始积分（新增学生 · ${init} 分）`, 'init:' + s.id, '新增学生');
            left -= step;
          }
          pointsApplied = true;
        } catch (e) { warn = '初始积分写入失败：' + e.message; }
      }
    }
    return ok(res, {
      id: s.id, initPoints: init, pointsApplied, warn,
      message: `已添加 ${name}` + (delta !== 0 ? `（初始积分 ${init} 分${pointsApplied ? '' : '，未生效'}）` : '')
    });
  }

  // 批量添加学生：姓名列表 + 班级 + 初始积分（积分中心按差值写入「初始积分」记录）
  if (pathname === '/api/teacher/students/batch' && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    let body = {};
    try { body = await readBodyBig(req); } catch (e) { return fail(res, '参数格式错误'); }
    const raw = Array.isArray(body.names) ? body.names : String(body.names || '').split(/[\n,，、;；\s]+/);
    const names = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
    if (!names.length) return fail(res, '请填写学生姓名');
    if (names.length > 200) return fail(res, '一次最多添加 200 人');

    const className = String(body.className || db.meta.className || '').trim().slice(0, 40);
    const init = Math.round(Number(body.initPoints == null ? 100 : body.initPoints));
    if (!Number.isFinite(init) || init < 0 || init > 10000) return fail(res, '初始积分需在 0 ~ 10000 之间');
    const password = String(body.password || require('../lib/local-secrets')('student')).trim();

    const exists = new Set(db.students.map((s) => String(s.name || '').trim()));
    let maxSid = 0;
    db.students.forEach((s) => {
      const n = Number(String(s.sid || '').replace(/\D/g, ''));
      if (Number.isFinite(n) && n > maxSid) maxSid = n;
    });
    const usedSid = new Set(db.students.map((s) => String(s.sid || '')));

    const added = [];
    const skipped = [];
    for (const name of names) {
      if (exists.has(name)) { skipped.push(name); continue; }
      let sid;
      do { maxSid += 1; sid = String(maxSid); } while (usedSid.has(sid));
      usedSid.add(sid);
      const salt = crypto.randomBytes(8).toString('hex');
      const stu = {
        id: uid('s'), sid, name, username: sid,
        passwordHash: hashPassword(password, salt), salt,
        className, subjects: [], combo: '', lang: '',
        base: init, bonus: 0, frozen: false, createdAt: new Date().toISOString(),
        initPoints: init, initBy: (auth.user && auth.user.name) || '后台'
      };
      db.students.push(stu);
      exists.add(name);
      added.push({ id: stu.id, name, sid });
    }
    save();
    broadcast('student', { batch: added.length });

    // 初始积分：积分中心底分为 100，非 100 时按差值写入手工记录（单条上限 100，自动拆分）
    let pointsApplied = 0;
    const warnings = [];
    const delta = init - 100;
    if (delta !== 0 && added.length) {
      let scores = null;
      try { scores = await centerScores(); } catch (e) { scores = null; }
      for (const a of added) {
        if (scores && scores.has(a.name)) {
          warnings.push(`${a.name} 在积分中心已有积分记录，跳过初始积分写入`);
          continue;
        }
        let left = Math.abs(delta);
        const sign = delta > 0 ? 1 : -1;
        try {
          while (left > 0) {
            const step = Math.min(100, left);
            await centerAdjust(a.name, sign * step,
              `初始积分（新增学生 · ${init} 分）`, 'init:' + a.id, '新增学生');
            left -= step;
          }
          pointsApplied++;
        } catch (e) {
          warnings.push(`${a.name} 初始积分写入失败：${e.message}`);
        }
      }
    }

    const message = `已添加 ${added.length} 人`
      + (skipped.length ? `，跳过已存在 ${skipped.length} 人` : '')
      + (delta !== 0 ? `，初始积分 ${init} 分（成功 ${pointsApplied} 人）` : '');
    return ok(res, { added, skipped, pointsApplied, warnings, message });
  }

  // 编辑学生班级信息：班级 / 组合 / 外语 / 选科（姓名与学号是跨系统唯一键，不允许改）
  const infoMatch = pathname.match(/^\/api\/teacher\/student\/([\w-]+)\/info$/);
  if (infoMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const s = db.students.find((x) => x.id === infoMatch[1]);
    if (!s) return fail(res, '学生不存在', 404);
    const body = await readBody(req);
    const pick = (v, n) => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, n);

    if (body.className != null) {
      const cls = pick(body.className, 40);
      if (!cls) return fail(res, '班级不能为空');
      s.className = cls;
    }
    if (body.combo != null) s.combo = pick(body.combo, 24);
    if (body.lang != null) s.lang = pick(body.lang, 16);
    if (Array.isArray(body.subjects)) {
      s.subjects = body.subjects.map((x) => pick(x, 12)).filter(Boolean).slice(0, 12);
    }
    s.infoUpdatedAt = new Date().toISOString();
    s.infoUpdatedBy = (auth.user && auth.user.name) || '后台';
    save();
    broadcast('student', { id: s.id });
    return ok(res, {
      id: s.id, name: s.name, className: s.className, combo: s.combo,
      lang: s.lang, subjects: s.subjects,
      message: `已更新 ${s.name} 的班级信息`
    });
  }

  // 删除 / 恢复学生：隐藏展示 + 积分不再计入（不删任何原始教学记录，随时可恢复）
  const hideMatch = pathname.match(/^\/api\/teacher\/student\/([\w-]+)\/hide$/);
  if (hideMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const s = db.students.find((x) => x.id === hideMatch[1]);
    if (!s) return fail(res, '学生不存在', 404);
    const body = await readBody(req);
    const hidden = body.hidden !== false;
    s.hidden = hidden;
    s.hiddenAt = hidden ? new Date().toISOString() : null;
    s.hiddenBy = (auth.user && auth.user.name) || '后台';
    save();

    // 同步积分中心：隐藏后不计分、不出现在名单与统计；恢复后历史分自动回来
    let synced = false;
    let warn = '';
    try {
      const payload = { name: s.name, hidden, by: '兑换后台' };
      let r = await centerCall('POST', '/api/students/hidden', payload);
      if (r.status === 401) { await centerLogin(true); r = await centerCall('POST', '/api/students/hidden', payload); }
      synced = !!(r.json && r.json.ok);
      if (!synced) warn = (r.json && r.json.error) || r.text || ('HTTP ' + r.status);
      CENTER.scores = null;
      CENTER.cacheAt = 0;
      MONTH_INFO.delete(String(s.name || '').trim());
    } catch (e) { warn = e.message; }

    broadcast('student', { id: s.id });
    return ok(res, {
      hidden, synced, warn,
      message: hidden
        ? `已删除 ${s.name}：积分不再计入、榜单隐藏${synced ? '' : '（积分中心同步失败，可稍后重试）'}`
        : `已恢复 ${s.name}：积分与榜单恢复${synced ? '' : '（积分中心同步失败，可稍后重试）'}`
    });
  }

  // 学生改名（学号、密码、积分、记录都不变）
  const nameMatch = pathname.match(/^\/api\/teacher\/student\/([\w-]+)\/name$/);
  if (nameMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const s = db.students.find((x) => x.id === nameMatch[1]);
    if (!s) return fail(res, '学生不存在', 404);
    const body = await readBody(req);
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    if (!name) return fail(res, '姓名不能为空');
    if (name.length > 12) return fail(res, '姓名最多 12 个字');
    const old = s.name;
    if (old === name) return ok(res, { message: '姓名未变化', name });
    s.name = name;
    save();
    broadcast('student', { id: s.id });
    return ok(res, { message: `已将「${old}」改名为「${name}」`, name, old });
  }

  // 重置密码
  const pwMatch = pathname.match(/^\/api\/teacher\/student\/([\w-]+)\/password$/);
  if (pwMatch && method === 'POST') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const s = db.students.find((x) => x.id === pwMatch[1]);
    if (!s) return fail(res, '学生不存在', 404);
    const body = await readBody(req);
    const pw = String(body.password || '').trim();
    if (pw.length < 4) return fail(res, '密码至少 4 位');
    s.passwordHash = hashPassword(pw, s.salt);
    save();
    return ok(res, { message: `已将 ${s.name} 的密码重置为 ${pw}` });
  }

  // 导出 CSV
  if (pathname === '/api/teacher/export' && method === 'GET') {
    const auth = requireRole(req, res, 'teacher');
    if (!auth) return;
    const nameOf = (id) => (db.students.find((s) => s.id === id) || {}).name || '';
    const rows = [['时间', '学生', '类型', '分值', '事由', '分类', '操作人']];
    db.logs.filter((l) => l.studentId).forEach((l) => {
      rows.push([
        new Date(l.createdAt).toLocaleString('zh-CN'), nameOf(l.studentId),
        l.type === 'add' ? '加分' : l.type === 'deduct' ? '扣分' : l.type === 'redeem' ? '兑换' : '退回',
        l.points, l.reason, l.category || '', l.operator || ''
      ]);
    });
    const csv = '\ufeff' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="points-${dateKey()}.csv"`
    });
    res.end(csv);
    return;
  }

  return fail(res, '接口不存在', 404);
}

// ---------------------------------------------------------------------------
// 静态文件
// ---------------------------------------------------------------------------
function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/board.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('页面不存在');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=60'
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// 服务启动
// ---------------------------------------------------------------------------
const requestGuard = require('../lib/http-guard')();
const server = http.createServer(async (req, res) => {
  if (!requestGuard(req, res)) return;
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  try {
    ensureCurrentPeriod();
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url.searchParams);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (e) {
    console.error('[error]', e);
    if (!res.headersSent) fail(res, e.message || '服务器内部错误', 500);
  }
});

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

loadDB();
loadSessions();

// 学风擂台：注入只读学生名单与积分中心通道；data/arena.json 由模块自动创建
ARENA.init({
  dataDir: DATA_DIR,
  mentorFile: path.join(ROOT, '..', '教学数据_导师.json'),      // 学风建设：违纪 / 迟到 / 宿舍检查
  manualFile: path.join(ROOT, '..', '积分中心', '手工调整.json'), // 导师手工违纪扣分
  getStudents: () => (db.students || []).filter((s) => !s.hidden),   // 已删除学生不参与配对/选择
  centerAdjust
});

// 每日竞猜：竞猜扣分 / 结算加分都走积分中心手工通道
QUIZ.init({ dataDir: DATA_DIR, centerScores, centerAdjust });

// 积分夺宝：扣分 / 大奖加分都走积分中心；exchangeMin 保证 100 底分不被花掉
TREASURE.init({ dataDir: DATA_DIR, centerScores, centerAdjust, exchangeMin: EXCHANGE_MIN });

// 擂台 · 任务挑战：扣分 / 判定发分都走积分中心手工通道
QST.init({ dataDir: DATA_DIR, centerScores, centerAdjust });

// 每天首次访问 / 定时检查：结算「昨天没有违纪扣分」的 10 分奖励
try { ensureDisciplineBonus(); } catch (e) { console.error('纪律奖励结算失败：', e.message); }
setInterval(() => { try { ensureDisciplineBonus(); } catch (e) { /* ignore */ } }, 5 * 60 * 1000);
// 学风擂台：启动 10 秒后检查一次，之后每 5 分钟检查是否有已结束的周待结算（幂等，失败自动重试）
setTimeout(() => { ARENA.ensureSettlement().catch(() => {}); }, 10 * 1000);
setInterval(() => { ARENA.ensureSettlement().catch(() => {}); }, 5 * 60 * 1000);
// 每日竞猜：18:00 后自动揭晓结算（幂等，失败下次重试）
setTimeout(() => { QUIZ.ensureSettle().catch(() => {}); }, 12 * 1000);
setInterval(() => { QUIZ.ensureSettle().catch(() => {}); }, 5 * 60 * 1000);

server.listen(PORT, HOST, () => {
  const ips = lanAddresses();
  console.log('');
  console.log('  ┌──────────────────────────────────────────────┐');
  console.log('  │        学生积分获取与兑换系统  已启动        │');
  console.log('  └──────────────────────────────────────────────┘');
  console.log('');
  console.log('  本机访问：  http://localhost:' + PORT);
  const shownDomain = db.meta.domain || DEFAULT_DOMAIN;
  console.log('  固定域名：  http://' + shownDomain + (shownDomain.includes(':') ? '' : ':' + PORT));
  ips.forEach((ip) => console.log('  局域网访问：http://' + ip + ':' + PORT));
  console.log('');
  console.log('  登录口令：见项目根目录 .local-secrets.json');
  
  console.log('');
  console.log('  多端同步：同一账号可在电脑 / 平板 / 手机同时登录，加减分与兑换实时同步');
  console.log('  数据文件：' + DB_FILE);
  console.log('  按 Ctrl+C 停止服务');
  console.log('');
});

function shutdown() {
  console.log('\n正在保存数据并退出…');
  try { if (saveTimer) clearTimeout(saveTimer); saveNow(); } catch (e) { console.error(e.message); }
  try { sessionDirty = true; flushSessions(); } catch (e) { console.error(e.message); }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
