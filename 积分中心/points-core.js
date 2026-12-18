'use strict';
/**
 * 积分中心 · 数据聚合与规则引擎
 * ---------------------------------------------------------------------------
 * 设计原则（对应需求「独立、可扩展、数据衔接与隔离」）：
 *   1. 只读：本模块对现有 教学数据_*.json 只做 readFileSync，从不写入。
 *   2. 隔离：所有写操作仅落在本目录（积分配置.json / 采集快照 / 备份）。
 *   3. 衔接：直接复用现有数据结构（学科作业/考试/阶段测试/知识点/学科记录，
 *      导师端违纪/迟到/巡堂），无需改动主系统任何文件。
 *   4. 可扩展：类别、规则条目均可动态增补；新增学科文件会被自动发现。
 */

const fs = require('fs');
const path = require('path');

const BASE_DIR = __dirname;
const ROOT = path.join(BASE_DIR, '..');
const CONFIG_FILE = path.join(BASE_DIR, '积分配置.json');
const CODE_FILE = path.join(BASE_DIR, '访问口令.json');
const BACKUP_DIR = path.join(BASE_DIR, '备份');
const ARCHIVE_DIR = path.join(BASE_DIR, '采集快照');
/* 手工加减分：导师系统里「增减」写入的分，按记录的实际分值计分（useRaw） */
const MANUAL_FILE = path.join(BASE_DIR, '手工调整.json');

const DEFAULT_CODE = require('../lib/local-secrets')('center');
const SNAPSHOT_TTL = 3000;   // 快照缓存 3 秒，避免频繁解析 11 个数据文件

/* 学科中文名 → 学科 key（用于知识点板块名对照，未知学科按中文名兜底） */
const SUBJECT_KEYS = {
  '物理': 'physics', '政治': 'politics', '语文': 'chinese',
  '数学A': 'math_a', '数学B': 'math_b', '英语': 'english',
  '日语': 'japanese', '化学': 'chemistry', '生物': 'biology',
  '历史': 'history', '地理': 'geography',
};

/* 作业状态（与主系统保持一致：优秀+4 / 按时+2 / 较差+1 / 补交0 / 请假0 / 缺交-1） */
/* 作业状态默认分值（2026-10 方案 v1.0）：优秀 +3 / 按时 +2 / 较差 +1 / 补交 0 / 请假 0 / 缺交 -3
   设计原则：完成即正向，质量只影响多少；缺交 -3 与按时 +2 为 1.5 倍关系，有痛感但不致命 */
const HW_STATUS = [
  { key: 'excellent', label: '优秀', points: 3 },
  { key: 'done', label: '按时', points: 2 },
  { key: 'poor', label: '较差', points: 1 },
  { key: 'late', label: '补交', points: 0 },
  { key: 'leave', label: '请假', points: 0 },
  { key: 'miss', label: '缺交', points: -3 },
];

/* 迟到节次（现有数据里的取值：上午 / 晚修 / 早读） */
const LATE_PERIODS = ['早读', '上午', '晚修'];

/* 类别定义：mode 决定规则形态
   items  —— 每个子项（违纪类型/作业状态/节次…）单独一条分值
   bands  —— 按得分率区间（考试、阶段测试）
   levels —— 按掌握等级（知识点 1-5 级）
*/
const CATEGORY_DEFS = [
  {
    key: 'violation', name: '违纪记录', icon: '⚠️',
    source: '教学数据_导师.json · discipline.violations',
    desc: '导师端登记的违纪条目，按「违纪类型」分别设分。默认每条扣 2 分，可按类型细分。',
    mode: 'items', tone: 'danger',
  },
  {
    key: 'late', name: '迟到登记', icon: '⏰',
    source: '教学数据_导师.json · discipline.late',
    desc: '按日期登记的迟到节次（早读 / 上午 / 晚修），每次按节次设分，默认 -1。',
    mode: 'items', tone: 'warn',
  },
  {
    key: 'patrol', name: '巡堂记录', icon: '🚶',
    source: '教学数据_导师.json · discipline.patrols',
    desc: '主系统的巡堂按「班级 + 节次」登记（不含学生），无法自动归属到个人，所以默认不产生个人事件；'
      + '若今后记录里带上学生姓名（student 或 students[] 字段），会自动纳入计分。',
    mode: 'items', tone: 'warn',
  },
  {
    /* 自动结算类（auto）：不由老师登记，而是由「没有负面记录」反向推导出来 */
    key: 'daily_clean', name: '日常无违纪', icon: '✅',
    source: '教学数据_导师.json · discipline.violations / late / patrols（反向推导）',
    desc: '按天自动结算：当天该生没有任何违纪、迟到、巡堂记录就计分，不需要老师登记。'
      + '同一周内重复达成会递减（100% → 70% → 50% → 35% → 25%），避免「天天躺赚」把总分推高。',
    mode: 'items', tone: 'success', decay: true,
  },
  {
    key: 'dorm_clean', name: '宿舍卫生达标', icon: '🛏️',
    source: '教学数据_导师.json · discipline.dorms / dormChecks（反向推导）',
    desc: '按天自动结算：当天该生所在宿舍没有内务问题记录就计分；走读生不参与，未分宿舍的按达标处理。'
      + '递减规则同「日常无违纪」。',
    mode: 'items', tone: 'success', decay: true,
  },
  {
    key: 'homework', name: '作业完成', icon: '📝',
    source: '各学科 · homeworks.records',
    desc: '六种作业状态分别设分，默认沿用主系统积分映射（优秀 +4 / 按时 +2 / 较差 +1 / 补交 0 / 请假 0 / 缺交 -1）。',
    mode: 'items', tone: 'info',
  },
  {
    key: 'exam', name: '考试成绩', icon: '📊',
    source: '各学科 · exams',
    desc: '按「得分率」分档设分，避免不同科目满分不同造成偏差。缺考不计分。',
    mode: 'bands', tone: 'success',
  },
  {
    key: 'quiz', name: '阶段测试', icon: '📈',
    source: '各学科 · quizs',
    desc: '章节/阶段测试同样按得分率分档，可与大考使用不同权重。',
    mode: 'bands', tone: 'success',
  },
  {
    key: 'knowledge', name: '知识点掌握', icon: '🧠',
    source: '各学科 · knowledge（1-5 级）',
    desc: '按当前掌握等级累计，5 级为最好。该类别反映「当前状态」，不受时间范围筛选影响。',
    mode: 'levels', tone: 'primary', ignoreRange: true,
  },
  {
    key: 'note', name: '学科老师记录', icon: '🗒️',
    source: '各学科 · notes',
    desc: '学科老师对学生的谈话/辅导记录，默认 0 分（仅作参考），需要时可设正分。',
    mode: 'items', tone: 'muted',
  },
  {
    key: 'points', name: '现有积分流水', icon: '🎯',
    source: '各学科 · points',
    desc: '主系统已经记录过的积分流水。默认关闭且 0 分，仅作对照展示，避免与新规则重复计分。',
    mode: 'items', tone: 'muted', defaultEnabled: false,
  },
  {
    key: 'manual', name: '手工调整', icon: '✍️',
    source: '积分中心 · 手工调整.json（导师系统「增减」写入）',
    desc: '导师在导师系统里直接给学生加/扣的分。每条记录带自己的分值，不受这里的分值设置影响'
      + '（本页分值仅作为「选原因时的默认建议值」展示）。记录可撤销，撤销后不计分。',
    mode: 'items', tone: 'primary', useRaw: true,
  },
];

/* 手工调整的预设原因（分值只是建议值，实际以每条记录的分值为准） */
/* 手工加减分预设（2026-10 方案 v1.0）
   加分：日常表扬 1-3 分；扣分：提醒性质 -1 ~ -3；「严重违纪」单列 -30（≈6 天收入） */
/* 与积分墙「加分项说明 / 扣分说明」逐条一致（项目名与分值的唯一标准见 积分兑换系统/server.js 的 DEFAULT_GUIDE）。
 * auto=true 表示由系统自动结算或学科作业评价计分，导师端只展示不可手选，避免重复计分。 */
const MANUAL_REASONS = [
  { key: 'a1', label: '当天无违纪', points: 2, group: '日常表现 · 系统自动结算', auto: true },
  { key: 'a2', label: '宿舍卫生达标', points: 2, group: '日常表现 · 系统自动结算', auto: true },
  { key: 'a3', label: '作业优秀', points: 1, group: '学业与课堂', auto: true },
  { key: 'a4', label: '考试、阶段测试进步20%', points: 6, group: '学业与课堂' },
  { key: 'a5', label: '主动找老师答疑', points: 2, group: '学业与课堂' },
  { key: 'a6', label: '课堂主动举手、小组互动', points: 2, group: '学业与课堂' },
  { key: 'a7', label: '课堂笔记（老师反馈）', points: 2, group: '学业与课堂' },
  { key: 'a8', label: '好人好事、拾金不昧', points: 3, group: '品格与班级服务' },
  { key: 'a9', label: '值日、劳动积极', points: 3, group: '品格与班级服务' },
  { key: 'a10', label: '参与班级活动与组织服务', points: 3, group: '品格与班级服务' },
  { key: 'a11', label: '主动打扫教室卫生、整理课桌', points: 5, group: '品格与班级服务' },
  { key: 'a12', label: '帮助同学答疑互助', points: 2, group: '品格与班级服务' },
  { key: 'a13', label: '坚持一周早操跟跑', points: 2, group: '品格与班级服务' },
  { key: 'a14', label: '获得各类奖项（校级 / 年级 / 学科竞赛等）', points: 20, group: '奖项与家校共育' },
  { key: 'a15', label: '家长反馈孩子在家自律、有进步', points: 30, group: '奖项与家校共育' },
  { key: 'a16', label: '与导师深度沟通', points: 10, group: '奖项与家校共育' },
  { key: 'd1', label: '早读、上午迟到', points: -2, group: '考勤' },
  { key: 'd2', label: '晚修迟到', points: -1, group: '考勤' },
  { key: 'd3', label: '上课睡觉', points: -5, group: '考勤' },
  { key: 'd4', label: '旷课、无故缺课', points: -30, group: '考勤' },
  { key: 'd5', label: '其他违纪', points: -3, group: '纪律' },
  { key: 'd6', label: '巡堂发现问题', points: -1, group: '纪律' },
  { key: 'd7', label: '扰乱宿舍秩序、同学冲突', points: -20, group: '纪律' },
  { key: 'd8', label: '私自玩手机', points: -100, group: '纪律' },
  { key: 'd9', label: '打架斗殴', points: -100, group: '纪律' },
  { key: 'd10', label: '谈恋爱', points: -100, group: '纪律' },
  { key: 'd11', label: '作业未交', points: -3, group: '作业与学习', auto: true },
  { key: 'd12', label: '作业质量较差', points: -1, group: '作业与学习', auto: true },
  { key: 'd13', label: '抄袭作业', points: -5, group: '作业与学习' },
  { key: 'd14', label: '背诵任务未完成', points: -10, group: '作业与学习' },
  { key: 'd15', label: '个人任务清单未完成', points: -20, group: '作业与学习' },
  { key: 'd16', label: '宿舍内务被通报批评', points: -20, group: '宿舍与卫生' },
  { key: 'd17', label: '卫生检查不合格', points: -10, group: '宿舍与卫生' },
  { key: 'd18', label: '损坏公物（另需照价赔偿）', points: -20, group: '宿舍与卫生' },
  { key: 'd19', label: '撒谎、隐瞒违纪事实', points: -20, group: '诚信' },
];

/* 边际递减：同一加分项重复达成的收益系数（第 1/2/3/4/5+ 次） */
const DECAY_STEPS = [1, 0.7, 0.5, 0.35, 0.25];
const DECAY_WINDOWS = ['day', 'week', 'month', 'all'];

const RANGE_PRESETS = [
  { key: 'all', label: '全部数据' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: '90d', label: '近 90 天' },
];

/* ------------------------------------------------------------------ */
/* 基础工具                                                           */
/* ------------------------------------------------------------------ */

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { return null; }
}

function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (d === undefined ? 0 : d);
}
function str(v) { return v === null || v === undefined ? '' : String(v); }
function round1(n) { return Math.round(n * 10) / 10; }

/* ------------------------------------------------------------------ */
/* 手工调整（导师系统「增减」→ 本目录 手工调整.json）                 */
/* ------------------------------------------------------------------ */

function todayStr(d) {
  const x = d || new Date();
  const p = n => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
}

/** 只返回可参与计分的记录（有姓名、分值合法） */
function readManual() {
  const j = readJson(MANUAL_FILE);
  return arr(j && j.records).filter(r => r && r.student && Number.isFinite(Number(r.points)));
}

/** 导师月度加分额度：当月该导师（by）的净加分量（正分手工记录，排除兑换退回/撤销类） */
function teacherQuotaInfo(by, cfg) {
  const config = cfg || loadConfig();
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const used = readManual()
    .filter(r => !r.deleted && str(r.by) === str(by) && Number(r.points) > 0 && str(r.date).slice(0, 7) === month)
    .filter(r => !/退回|撤销/.test(str(r.reason)))
    .reduce((a, r) => a + (Number(r.points) || 0), 0);
  const g = obj(config.global);
  const quota = numOr(obj(g.teacherQuotas)[str(by)], numOr(g.teacherQuotaDefault, 0));
  const u = round1(used);
  return { month, by: str(by), used: u, quota, remain: round1(Math.max(0, quota - u)), exhausted: u >= quota };
}

/** 设置导师配额（admin）：quota=null 表示恢复默认；返回新配置 */
function setTeacherQuota(teacher, quota, who) {
  const t = str(teacher).trim();
  if (!t) throw new Error('缺少导师姓名');
  const config = loadConfig();
  const quotas = obj(config.global.teacherQuotas);
  if (quota === null || quota === undefined || quota === '') delete quotas[t];
  else {
    const n = Number(quota);
    if (!Number.isFinite(n) || n < 0) throw new Error('额度必须是不小于 0 的数字');
    quotas[t] = n;
  }
  const next = JSON.parse(JSON.stringify(config));
  next.global.teacherQuotas = quotas;
  return saveConfig(next, who);
}

/** 列出全部导师配额（默认 + 覆盖） */
function teacherQuotaList(names, cfg) {
  const config = cfg || loadConfig();
  const g = obj(config.global);
  const def = numOr(g.teacherQuotaDefault, 0);
  const quotas = obj(g.teacherQuotas);
  return (names || []).map(n => ({ teacher: n, quota: numOr(quotas[n], def), overridden: quotas[n] !== undefined }));
}

function loadManualDoc() {
  const j = readJson(MANUAL_FILE);
  return {
    schema: num(j && j.schema, 1),
    updatedAt: str(j && j.updatedAt) || null,
    records: arr(j && j.records),
  };
}

/* 串行写队列：两个请求同时改同一个文件时不会互相覆盖 */
let MANUAL_QUEUE = Promise.resolve();
function withManualLock(fn) {
  const run = MANUAL_QUEUE.then(fn, fn);
  MANUAL_QUEUE = run.then(() => {}, () => {});
  return run;
}

function writeManualDoc(doc) {
  ensureDir(BASE_DIR);
  ensureDir(BACKUP_DIR);
  const prev = readJson(MANUAL_FILE);
  if (prev) {
    try {
      fs.writeFileSync(path.join(BACKUP_DIR, `手工调整_${stamp()}.json`), JSON.stringify(prev, null, 2), 'utf8');
    } catch (e) { /* 备份失败不影响主流程 */ }
  }
  doc.schema = 1;
  doc.updatedAt = new Date().toISOString();
  const tmp = MANUAL_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  fs.renameSync(tmp, MANUAL_FILE);       // 原子替换，避免写一半被读到
  clearCache();                          // 快照缓存立即失效
  return doc;
}

/**
 * 新增一条手工加减分。
 * @param {{student:string, points:number, reason?:string, note?:string, date?:string}} input
 * @param {string} who 操作人（账号/姓名），写进流水便于追溯
 */
function addManual(input, who) {
  const b = obj(input);
  const name = str(b.student).trim();
  if (!name) throw new Error('缺少学生姓名');
  const pts = num(b.points, NaN);
  if (!Number.isFinite(pts)) throw new Error('分值必须是数字');
  if (Math.abs(pts) < 0.001) throw new Error('分值不能为 0');
  // 单次分值不设上限（仅校验为有限数字）
  const reason = str(b.reason).trim() || '其他';
  const note = str(b.note).trim().slice(0, 200);
  const now = new Date();
  const date = str(b.date).trim() || todayStr(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式应为 YYYY-MM-DD');

  return withManualLock(() => {
    const doc = loadManualDoc();
    const rec = {
      id: 'm_' + now.getTime().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
      student: name,
      points: round1(pts),
      reason,
      note,
      date,
      ts: now.getTime(),
      by: str(who) || str(b.by) || '',
      deleted: false,
    };
    doc.records.push(rec);
    writeManualDoc(doc);
    return rec;
  });
}

/** 撤销一条手工记录（软删，留痕；撤销后不计分） */
function removeManual(id, who) {
  const key = str(id).trim();
  if (!key) throw new Error('缺少记录 id');
  return withManualLock(() => {
    const doc = loadManualDoc();
    const rec = doc.records.find(r => r && String(r.id) === key);
    if (!rec) {
      const e = new Error('找不到该记录（可能已被撤销）');
      e.code = 404;
      throw e;
    }
    if (rec.deleted) return rec;
    rec.deleted = true;
    rec.deletedAt = new Date().toISOString();
    rec.deletedBy = str(who) || '';
    writeManualDoc(doc);
    return rec;
  });
}

/** 列表（默认只给未撤销的，按时间倒序） */
function listManual(opts) {
  const o = obj(opts);
  const doc = loadManualDoc();
  let list = doc.records.filter(r => r && r.student);
  if (!o.includeDeleted) list = list.filter(r => !r.deleted);
  if (o.student) {
    const n = str(o.student).trim();
    list = list.filter(r => str(r.student) === n);
  }
  return list.slice().sort((a, b) => num(b.ts) - num(a.ts));
}


function isSubjectFile(name) {
  if (!/^教学数据_.+\.json$/.test(name)) return false;
  if (/^教学数据_(公共|消息|统计)\.json$/.test(name)) return false;
  if (/^教学数据_导师/.test(name)) return false;
  if (/^教学数据_自定义_/.test(name)) return false;
  if (/^教学数据备份/.test(name)) return false;
  return true;
}

/* 知识点板块中文名：从主系统 HTML 里只读提取，避免重复维护一份表 */
let MODULE_NAMES = null;
function moduleNames() {
  if (MODULE_NAMES) return MODULE_NAMES;
  MODULE_NAMES = {};
  try {
    const html = fs.readFileSync(path.join(ROOT, '教学管理系统.html'), 'utf8');
    const re = /\{\s*id:\s*'([a-z0-9_]+)'\s*,\s*name:\s*'([^']+)'/g;
    let m;
    while ((m = re.exec(html))) { if (!MODULE_NAMES[m[1]]) MODULE_NAMES[m[1]] = m[2]; }
  } catch (e) { /* 文件缺失时用 key 兜底 */ }
  return MODULE_NAMES;
}

function moduleLabel(id) {
  const map = moduleNames();
  return map[id] || id;
}

/* ------------------------------------------------------------------ */
/* 快照：只读采集现有数据                                             */
/* ------------------------------------------------------------------ */

let CACHE = { at: 0, data: null };

function subjectFiles() {
  let names = [];
  try { names = fs.readdirSync(ROOT); } catch (e) { return []; }
  return names
    .filter(isSubjectFile)
    .map(name => {
      const label = name.replace(/^教学数据_/, '').replace(/\.json$/, '');
      const file = path.join(ROOT, name);
      let mtime = 0, size = 0;
      try { const st = fs.statSync(file); mtime = st.mtimeMs; size = st.size; } catch (e) {}
      return { name, label, key: SUBJECT_KEYS[label] || label, file, mtime, size };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

function makeStudentPool(subjects, mentor) {
  const pool = new Map();
  const touch = name => {
    const key = str(name).trim();
    if (!key) return null;
    if (!pool.has(key)) {
      pool.set(key, { name: key, classes: new Set(), subjects: new Set(), ids: {}, orphan: true });
    }
    return pool.get(key);
  };

  subjects.forEach(sb => {
    arr(sb.data && sb.data.students).forEach(s => {
      if (!s || !s.name) return;
      const rec = touch(s.name);
      if (!rec) return;
      rec.orphan = false;
      if (s.class) rec.classes.add(str(s.class));
      rec.subjects.add(sb.label);
      if (s.id) rec.ids[sb.label] = s.id;
    });
  });

  // 违纪/迟到里出现但学科名单没有的名字：保留，标注「名册外」
  const dis = obj(mentor && mentor.discipline);
  arr(dis.violations).forEach(v => { if (v && v.student) touch(v.student); });
  Object.keys(obj(dis.late)).forEach(n => touch(n));
  arr(dis.patrols).forEach(p => {
    if (!p) return;
    if (p.student) touch(p.student);
    arr(p.students).forEach(n => touch(n));
  });

  // 手工调整（导师系统写入）里出现、但学科名册没有的名字：同样保留并标注「名册外」
  readManual().forEach(r => { if (r && !r.deleted && r.student) touch(r.student); });

  return pool;
}

/**
 * 自动按天结算：日常无违纪 / 宿舍卫生达标
 * ------------------------------------------------------------------
 * 由「没有负面记录」反向推导出达标日，不需要老师逐条登记：
 *   - daily_clean：当天该生没有任何 违纪 / 迟到 / 巡堂 记录 → 计一条
 *   - dorm_clean ：当天该生所在宿舍没有任何内务问题记录 → 计一条（走读生跳过）
 * 起始日由 积分配置.json 的 global.autoBonusFrom 控制（空则取当月 1 日），
 * 避免一上线就把整个学期全部天数补算出来、导致全班积分瞬间暴涨。
 */
const AUTO_MAX_DAYS = 366;

function autoBonusFrom() {
  const cfg = readJson(CONFIG_FILE) || {};
  const g = obj(cfg.global);
  const s = str(g.autoBonusFrom);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-01`;
}

/** 计分起算日（积分清空用）：早于此日（或无日期）的事件一律不计分，历史数据仍保留可回退 */
function countStart() {
  const cfg = readJson(CONFIG_FILE) || {};
  const g = obj(cfg.global);
  const s = str(g.countFrom);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/** 每日自动奖励的结算时刻（默认 22 点）：未到点只结算到昨天，避免「当天还没过完就发分」 */
function autoBonusHour() {
  const cfg = readJson(CONFIG_FILE) || {};
  const v = obj(cfg.global).autoBonusHour;
  if (v === null || v === undefined || v === '') return 22;   // 注意 Number(null)=0，不能直接转
  const h = Number(v);
  return Number.isFinite(h) && h >= 0 && h <= 23 ? Math.floor(h) : 22;
}

/** 自动奖励可结算到的最后一天 */
function autoBonusEnd() {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() < autoBonusHour()) d.setDate(d.getDate() - 1);
  return todayStr(d);
}

function pushAutoBonus(dis, names, push) {
  const from = autoBonusFrom();
  const to = autoBonusEnd();
  if (!from || from > to) return;

  const days = [];
  {
    const cur = new Date(from + 'T00:00:00');
    const end = new Date(to + 'T00:00:00');
    for (let i = 0; i < AUTO_MAX_DAYS && cur <= end; i++) {
      const p = n => String(n).padStart(2, '0');
      days.push(`${cur.getFullYear()}-${p(cur.getMonth() + 1)}-${p(cur.getDate())}`);
      cur.setDate(cur.getDate() + 1);
    }
  }
  if (!days.length) return;

  /* 有负面记录的「人 - 日」 */
  const bad = new Map();
  const mark = (name, date) => {
    const k = str(name).trim();
    const d = str(date).slice(0, 10);
    if (!k || !d) return;
    if (!bad.has(k)) bad.set(k, new Set());
    bad.get(k).add(d);
  };
  arr(dis.violations).forEach(v => { if (v) mark(v.student, v.date); });
  Object.keys(obj(dis.late)).forEach(n => Object.keys(obj(dis.late[n])).forEach(d => mark(n, d)));
  arr(dis.patrols).forEach(p => {
    if (!p) return;
    if (p.student) mark(p.student, p.date);
    arr(p.students).forEach(n => mark(n, p.date));
  });

  /* 宿舍归属 + 宿舍有问题的「间 - 日」 */
  const dormOf = new Map();
  arr(dis.dorms).forEach(dr => {
    if (!dr) return;
    arr(dr.members).forEach(m => { const k = str(m).trim(); if (k) dormOf.set(k, dr); });
  });
  const dormBad = new Map();
  arr(dis.dormChecks).forEach(c => {
    if (!c) return;
    const key = str(c.dormId) || str(c.dormNo);
    const d = str(c.date).slice(0, 10);
    if (!key || !d) return;
    if (!dormBad.has(key)) dormBad.set(key, new Set());
    dormBad.get(key).add(d);
  });
  const daySet = new Set(arr(dis.dayStudents).map(s => str(s).trim()));

  names.forEach(name => {
    const k = str(name).trim();
    if (!k) return;
    const myBad = bad.get(k);
    const dr = dormOf.get(k);
    const isDay = daySet.has(k);
    const dmBad = dr ? (dormBad.get(str(dr.id)) || dormBad.get(str(dr.no))) : null;
    days.forEach(date => {
      if (!(myBad && myBad.has(date))) {
        push({
          id: `daily_clean|${k}|${date}`, cat: 'daily_clean', sub: 'ok',
          student: k, subject: '', subjectKey: '', date,
          title: '当天无违纪', detail: `${date} 无违纪 / 迟到 / 巡堂记录`,
        });
      }
      if (isDay) return;                    // 走读生不参与宿舍评分
      if (dmBad && dmBad.has(date)) return;  // 宿舍当天有问题，不给分
      push({
        id: `dorm_clean|${k}|${date}`, cat: 'dorm_clean', sub: 'ok',
        student: k, subject: '', subjectKey: '', date,
        title: '宿舍卫生达标', detail: dr ? `宿舍 ${str(dr.no)} 内务无问题` : '未登记宿舍，按达标处理',
      });
    });
  });
}

/**
 * 构建全量快照
 * @param {boolean} force 跳过缓存
 */
function buildSnapshot(force) {
  const now = Date.now();
  if (!force && CACHE.data && now - CACHE.at < SNAPSHOT_TTL) return CACHE.data;

  const subjects = subjectFiles().map(f => ({ ...f, data: readJson(f.file) }))
    .filter(f => f.data);
  const mentor = readJson(path.join(ROOT, '教学数据_导师.json')) || {};
  const pool = makeStudentPool(subjects, mentor);

  const events = [];
  const push = (ev) => { if (ev && ev.student) events.push(ev); };

  /* 1) 学科类：作业 / 考试 / 阶段测试 / 知识点 / 学科记录 / 积分流水 */
  subjects.forEach(sb => {
    const d = sb.data;
    const idToName = new Map();
    arr(d.students).forEach(s => { if (s && s.id && s.name) idToName.set(s.id, s.name); });

    arr(d.homeworks).forEach(hw => {
      if (!hw || !hw.id) return;
      const recs = obj(hw.records);
      Object.keys(recs).forEach(sid => {
        const name = idToName.get(sid);
        if (!name) return;
        const status = str(recs[sid]);
        if (!status) return;
        push({
          id: `homework|${sb.key}|${hw.id}|${sid}`,
          cat: 'homework', sub: status,
          student: name, subject: sb.label, subjectKey: sb.key,
          date: str(hw.date), title: str(hw.title) || '作业',
          detail: (HW_STATUS.find(x => x.key === status) || {}).label || status,
        });
      });
    });

    arr(d.exams).forEach(ex => {
      if (!ex || !ex.id) return;
      const full = num(ex.fullScore, 0);
      arr(ex.records).forEach(r => {
        if (!r) return;
        const name = idToName.get(r.studentId);
        if (!name) return;
        const score = r.score;
        if (score === null || score === undefined || score === '' || !Number.isFinite(Number(score))) return;
        if (!full) return;
        const rate = round1(num(score) / full * 100);
        push({
          id: `exam|${sb.key}|${ex.id}|${r.studentId}`,
          cat: 'exam', sub: 'rate', rate, score: num(score), fullScore: full,
          student: name, subject: sb.label, subjectKey: sb.key,
          date: str(ex.date), title: str(ex.name) || '考试',
          detail: `${num(score)}/${full} · 得分率 ${rate}%`,
        });
      });
    });

    arr(d.quizs).forEach(qz => {
      if (!qz || !qz.id) return;
      const full = num(qz.fullScore, 0);
      arr(qz.records).forEach(r => {
        if (!r) return;
        const name = idToName.get(r.studentId);
        if (!name) return;
        const score = r.score;
        if (score === null || score === undefined || score === '' || !Number.isFinite(Number(score))) return;
        if (!full) return;
        const rate = round1(num(score) / full * 100);
        push({
          id: `quiz|${sb.key}|${qz.id}|${r.studentId}`,
          cat: 'quiz', sub: 'rate', rate, score: num(score), fullScore: full,
          student: name, subject: sb.label, subjectKey: sb.key,
          date: str(qz.date), title: str(qz.name) || '阶段测试',
          detail: `${num(score)}/${full} · 得分率 ${rate}%`,
        });
      });
    });

    const know = obj(d.knowledge);
    Object.keys(know).forEach(sid => {
      const name = idToName.get(sid);
      if (!name) return;
      const mods = obj(know[sid]);
      Object.keys(mods).forEach(mid => {
        const lv = Number(mods[mid]);
        if (!Number.isFinite(lv) || lv <= 0) return;
        push({
          id: `knowledge|${sb.key}|${sid}|${mid}`,
          cat: 'knowledge', sub: String(lv),
          student: name, subject: sb.label, subjectKey: sb.key,
          date: '', title: moduleLabel(mid),
          detail: `掌握等级 ${lv} / 5`,
        });
      });
    });

    arr(d.notes).forEach(nt => {
      if (!nt) return;
      const name = idToName.get(nt.studentId) || str(nt.student) || '';
      if (!name) return;
      push({
        id: `note|${sb.key}|${nt.id || (nt.date + '|' + name)}`,
        cat: 'note', sub: 'note',
        student: name, subject: sb.label, subjectKey: sb.key,
        date: str(nt.date), title: '学科老师记录',
        detail: str(nt.content).slice(0, 120),
      });
    });

    arr(d.points).forEach(p => {
      if (!p) return;
      const name = idToName.get(p.studentId) || str(p.studentName) || '';
      if (!name) return;
      push({
        id: `points|${sb.key}|${p.id || (p.studentId + '|' + p.ts)}`,
        cat: 'points', sub: str(p.type) || 'other',
        student: name, subject: sb.label, subjectKey: sb.key,
        date: str(p.date), title: str(p.note).slice(0, 80) || '积分流水',
        detail: `${num(p.points)} 分 · ${str(p.note).slice(0, 60)}`,
        rawPoints: num(p.points),
      });
    });
  });

  /* 2) 导师端：违纪 / 迟到 / 巡堂 */
  const dis = obj(mentor.discipline);
  arr(dis.violations).forEach(v => {
    if (!v) return;
    const type = str(v.type) || '其他违纪';
    push({
      id: `violation|${v.id || (v.student + '|' + v.date + '|' + type)}`,
      cat: 'violation', sub: type,
      student: str(v.student), subject: '', subjectKey: '',
      date: str(v.date), title: type,
      detail: str(v.content || v.type || type) + (v.period ? `（${v.period}）` : ''),
    });
  });

  arr(dis.patrols).forEach(p => {
    if (!p) return;
    const type = str(p.type) || str(p.content) || '巡堂问题';
    const names = p.student ? [str(p.student)] : arr(p.students).map(str);
    names.filter(Boolean).forEach(name => {
      push({
        id: `patrol|${p.id || (name + '|' + p.date + '|' + type)}|${name}`,
        cat: 'patrol', sub: type,
        student: name, subject: '', subjectKey: '',
        date: str(p.date), title: type,
        detail: str(p.content || type) + (p.period ? `（${p.period}）` : ''),
      });
    });
  });

  Object.keys(obj(dis.late)).forEach(name => {
    const days = obj(dis.late[name]);
    Object.keys(days).forEach(date => {
      arr(days[date]).forEach(period => {
        push({
          id: `late|${name}|${date}|${period}`,
          cat: 'late', sub: str(period) || '上午',
          student: name, subject: '', subjectKey: '',
          date: str(date), title: `${period}迟到`,
          detail: `${date} ${period}迟到`,
        });
      });
    });
  });

  /* 3) 手工调整：导师系统「增减」写入的分（useRaw，按记录分值计分） */
  readManual().forEach(r => {
    if (!r || r.deleted) return;
    const p = num(r.points);
    if (!p) return;
    push({
      id: `manual|${r.id || (r.student + '|' + r.ts)}`,
      cat: 'manual', sub: str(r.reason) || '其他',
      student: str(r.student), subject: '', subjectKey: '',
      date: str(r.date), title: str(r.reason) || '手工调整',
      detail: [str(r.note), r.by ? `by ${str(r.by)}` : ''].filter(Boolean).join(' · '),
      rawPoints: p,
    });
  });

  /* 4) 自动按天结算：日常无违纪 / 宿舍卫生达标 */
  pushAutoBonus(dis, Array.from(pool.keys()), push);

  const students = Array.from(pool.values()).map(s => ({    name: s.name,
    class: Array.from(s.classes)[0] || '',
    classes: Array.from(s.classes).sort(),
    subjects: Array.from(s.subjects).sort(),
    subjectCount: s.subjects.size,
    orphan: s.orphan,
  })).sort((a, b) => a.name.localeCompare(b.name, 'zh'));

  const classSet = new Set();
  students.forEach(s => s.classes.forEach(c => classSet.add(c)));

  const files = subjects.map(s => ({ label: s.label, name: s.name, mtime: s.mtime, size: s.size }));

  const data = {
    generatedAt: new Date().toISOString(),
    files,
    students,
    classes: Array.from(classSet).sort(),
    events,
    moduleNames: moduleNames(),
    counts: {
      subjects: subjects.length,
      students: students.length,
      events: events.length,
    },
  };
  CACHE = { at: now, data };
  return data;
}

function clearCache() { CACHE = { at: 0, data: null }; }

/* ------------------------------------------------------------------ */
/* 默认规则                                                           */
/* ------------------------------------------------------------------ */

function seedItemKeys(snapshot, catKey) {
  const set = new Set();
  snapshot.events.forEach(e => { if (e.cat === catKey && e.sub) set.add(e.sub); });
  return Array.from(set);
}

function defaultConfig(snapshot) {
  snapshot = snapshot || buildSnapshot();

  const category = (def) => {
    const base = {
      key: def.key, name: def.name, icon: def.icon, mode: def.mode,
      enabled: def.defaultEnabled !== false,
      desc: def.desc, source: def.source, tone: def.tone || 'muted',
      ignoreRange: !!def.ignoreRange,
      useRaw: !!def.useRaw,          // 按事件自带分值计分（手工调整）
    };

    if (def.mode === 'items') {
      let items = [];
      if (def.key === 'homework') {
        items = HW_STATUS.map(x => ({ key: x.key, label: x.label, points: x.points, enabled: true }));
      } else if (def.key === 'late') {
        items = LATE_PERIODS.map(p => ({ key: p, label: `${p}迟到`, points: -1, enabled: true }));
      } else if (def.key === 'note') {
        items = [{ key: 'note', label: '学科老师记录', points: 0, enabled: true }];
      } else if (def.key === 'points') {
        items = ['homework', 'class', 'extra', 'draw'].map(k => ({
          key: k, label: ({ homework: '作业积分', class: '课堂积分', extra: '额外加分', draw: '抽奖/活动' })[k] || k,
          points: 0, enabled: false,
        }));
      } else if (def.key === 'manual') {
        items = MANUAL_REASONS.map(x => ({ key: x.key, label: x.label, points: x.points, enabled: true }));
      } else if (def.key === 'daily_clean') {
        items = [{ key: 'ok', label: '当天无违纪', points: 3, enabled: true }];
      } else if (def.key === 'dorm_clean') {
        items = [{ key: 'ok', label: '当天宿舍达标', points: 2, enabled: true }];
      } else {
        // 违纪 / 巡堂：按现有数据里出现过的子项动态生成，保证「可扩展」
        // 分值按方案：迟到 -1 / 上课睡觉 -2 / 其他违纪 -3；巡堂统一 -1
        const guessPoints = (k) => {
          if (def.key !== 'violation') return -1;
          if (/迟到/.test(k)) return -1;
          if (/睡觉/.test(k)) return -2;
          return -3;
        };
        items = seedItemKeys(snapshot, def.key).map(k => ({ key: k, label: k, points: guessPoints(k), enabled: true }));
        if (!items.length) items = [{ key: '其他', label: '其他', points: def.key === 'violation' ? -3 : -1, enabled: true }];
      }
      base.items = items;
      base.fallback = {
        label: '未列出的子项',
        points: ['homework', 'manual', 'daily_clean', 'dorm_clean'].includes(def.key) ? 0 : -1,
        enabled: true,
      };
    }

    if (def.mode === 'bands') {
      // 按文化班真实得分率（实测 18%-59%）设档，考试只加不扣，避免基础薄弱学生长期负分
      base.bands = def.key === 'quiz'
        ? [
          { min: 85, label: '优秀（得分率 ≥ 85%）', points: 4, enabled: true },
          { min: 70, label: '良好（70% - 84%）', points: 2, enabled: true },
          { min: 60, label: '达标（60% - 69%）', points: 1, enabled: true },
          { min: 0, label: '待提升（< 60%）', points: 0, enabled: true },
        ]
        : [
          { min: 85, label: '优秀（得分率 ≥ 85%）', points: 8, enabled: true },
          { min: 70, label: '良好（70% - 84%）', points: 5, enabled: true },
          { min: 60, label: '达标（60% - 69%）', points: 3, enabled: true },
          { min: 45, label: '接近达标（45% - 59%）', points: 1, enabled: true },
          { min: 0, label: '待提升（< 45%）', points: 0, enabled: true },
        ];
    }

    if (def.mode === 'levels') {
      // 2 级不倒扣：知识点薄弱需要的是补，不是罚
      base.levels = [
        { level: 5, label: '5 级 · 熟练', points: 2, enabled: true },
        { level: 4, label: '4 级 · 掌握', points: 1, enabled: true },
        { level: 3, label: '3 级 · 基本', points: 0, enabled: true },
        { level: 2, label: '2 级 · 薄弱', points: 0, enabled: true },
        { level: 1, label: '1 级 · 未入门', points: -1, enabled: true },
      ];
    }

    /* 边际递减（defaultDecay）：同一加分项重复达成时收益逐次打折，
       防止某一项高频加分（如每天「无违纪 +3」）把总分一路推高。
       window 决定「第几次」按什么周期重置：day / week / month / all。
       steps 是第 1..N 次的系数，超出取最后一个；minPoints 是折算后保底分。 */
    if (def.decay) {
      base.decay = {
        enabled: true,
        window: 'month',           // 每月重置
        minPoints: 0,              // 不保底，允许 0.5 这类小数（设为 2 分时 >350 天只加 0.5）
        tiers: [
          { max: 250, f: 1 },      // 当月累计 ≤250 分：全额
          { max: 350, f: 0.5 },    // 250~350：减半
          { max: 0, f: 0.25 },     // >350：四分之一（0 = 无上限）
        ],
      };
    }

    return base;
  };

  return {
    schema: 1,
    meta: { rev: 0, updatedAt: null, updatedBy: '' },
    global: {
      baseScore: 100, capMax: null, capMin: null, rounding: 1, autoBonusFrom: '',
      teacherQuotaDefault: 0,     // 导师每月可加给学生的默认额度（新建账户为 0，admin 按人调整）
      teacherQuotas: {},          // { '导师姓名': 额度 }，未列出的用默认
      countFrom: '',              // 计分起算日（积分清空），空 = 从全部历史起算
      autoBonusHour: null,        // 每日自动奖励结算时刻，null = 默认 22 点
      lastResetAt: null,
      lastResetBy: '',
    },
    categories: CATEGORY_DEFS.map(category),
  };
}

/* ------------------------------------------------------------------ */
/* 配置读写与合并                                                     */
/* ------------------------------------------------------------------ */

function numOr(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

/** 递减配置归一化：已保存的设置优先，缺项用默认补（月度累计分档 tiers） */
function normalizeDecay(saved, def) {
  const s = saved && typeof saved === 'object' ? saved : null;
  const d = def && typeof def === 'object' ? def : null;
  if (!s && !d) return null;
  const pickTiers = (t) => arr(t)
    .map(x => ({ max: Math.max(0, numOr(x && x.max, 0)), f: Math.min(1, Math.max(0, numOr(x && x.f, 1))) }))
    .filter(x => x.f > 0)
    .sort((a, b) => (a.max === 0 ? Infinity : a.max) - (b.max === 0 ? Infinity : b.max));
  const savedTiers = pickTiers(s && s.tiers);
  const defTiers = pickTiers(d && d.tiers);
  const tiers = (savedTiers.length ? savedTiers : (defTiers.length ? defTiers : [
    { max: 250, f: 1 }, { max: 350, f: 0.5 }, { max: 0, f: 0.25 },
  ]));
  const win = str(s && s.window);
  return {
    enabled: s ? s.enabled !== false : (d ? d.enabled !== false : true),
    window: DECAY_WINDOWS.includes(win)
      ? win
      : (DECAY_WINDOWS.includes(str(d && d.window)) ? str(d.window) : 'month'),
    tiers,
    minPoints: Math.max(0, numOr(s && s.minPoints, numOr(d && d.minPoints, 0))),
  };
}

function normalizeCategory(cat, def) {
  const out = {
    key: str(cat.key), name: str(cat.name) || def.name, icon: str(cat.icon) || def.icon || '',
    mode: def.mode, enabled: cat.enabled !== false,
    desc: str(cat.desc) || def.desc, source: str(cat.source) || def.source,
    tone: str(cat.tone) || def.tone || 'muted',
    ignoreRange: !!(cat.ignoreRange === undefined ? def.ignoreRange : cat.ignoreRange),
    useRaw: !!(def.useRaw || cat.useRaw),
    auto: !!def.auto,
    decay: normalizeDecay(cat.decay, def.decay),
  };

  if (out.mode === 'items') {
    const saved = arr(cat.items).filter(i => i && i.key);
    const defaults = arr(def.items);
    const map = new Map(saved.map(i => [str(i.key), i]));
    const items = defaults.map(d => {
      const s = map.get(d.key);
      map.delete(d.key);
      return {
        key: d.key,
        label: str((s && s.label) || d.label || d.key),
        points: Math.max(-100, Math.min(100, numOr(s && s.points, d.points))),
        enabled: !(s && s.enabled === false),
      };
    });
    // 用户新增的条目（非默认）保留，便于扩展
    map.forEach(i => items.push({
      key: str(i.key), label: str(i.label || i.key),
      points: Math.max(-100, Math.min(100, numOr(i.points, 0))),
      enabled: i.enabled !== false,
    }));
    out.items = items;
    const fb = obj(cat.fallback);
    const fbd = obj(def.fallback);
    out.fallback = {
      label: str(fb.label || fbd.label || '未列出的子项'),
      points: Math.max(-100, Math.min(100, numOr(fb.points, numOr(fbd.points, -1)))),
      enabled: fb.enabled !== false,
    };
  }

  if (out.mode === 'bands') {
    let bands = arr(cat.bands)
      .filter(b => b && b.min !== undefined && Number.isFinite(Number(b.min)))
      .map(b => ({
        min: Math.max(0, Math.min(100, numOr(b.min, 0))),
        label: str(b.label) || `得分率 ≥ ${numOr(b.min, 0)}%`,
        points: Math.max(-100, Math.min(100, numOr(b.points, 0))),
        enabled: b.enabled !== false,
      }))
      .sort((a, b) => b.min - a.min);
    if (!bands.length) bands = arr(def.bands).map(b => ({ ...b }));
    // 去重（同 min 只留一个）
    const seen = new Set();
    bands = bands.filter(b => { if (seen.has(b.min)) return false; seen.add(b.min); return true; });
    out.bands = bands;
  }

  if (out.mode === 'levels') {
    const saved = arr(cat.levels).filter(l => l && Number.isFinite(Number(l.level)));
    const map = new Map(saved.map(l => [String(l.level), l]));
    out.levels = arr(def.levels).map(d => {
      const s = map.get(String(d.level));
      map.delete(String(d.level));
      return {
        level: d.level,
        label: str((s && s.label) || d.label),
        points: Math.max(-100, Math.min(100, numOr(s && s.points, d.points))),
        enabled: !(s && s.enabled === false),
      };
    }).sort((a, b) => b.level - a.level);
    map.forEach((l, k) => out.levels.push({
      level: numOr(k, 0), label: str(l.label || k),
      points: Math.max(-100, Math.min(100, numOr(l.points, 0))), enabled: l.enabled !== false,
    }));
  }

  return out;
}

/** 保存的配置与默认配置合并（新增类别/条目自动补齐，用户分值优先） */
function mergeConfig(defaults, saved) {
  if (!saved || !Array.isArray(saved.categories)) return defaults;
  const savedMap = new Map(saved.categories.filter(c => c && c.key).map(c => [str(c.key), c]));
  // 以「生成的默认配置」为模板，而不是 CATEGORY_DEFS（后者的子项是动态生成的）
  const categories = arr(defaults.categories).map(def => {
    const s = savedMap.get(def.key);
    savedMap.delete(def.key);
    return s ? normalizeCategory(s, def) : def;
  });
  // 未知类别（人工扩展的）原样保留，但不参与计算
  savedMap.forEach(c => categories.push({ ...c, mode: str(c.mode) || 'items', enabled: false, unknown: true }));

  const g = obj(saved.global);
  const dg = defaults.global;
  return {
    schema: 1,
    meta: {
      rev: numOr(obj(saved.meta).rev, 0),
      updatedAt: str(obj(saved.meta).updatedAt) || null,
      updatedBy: str(obj(saved.meta).updatedBy) || '',
    },
    global: {
      baseScore: numOr(g.baseScore, dg.baseScore),
      capMax: g.capMax === null || g.capMax === undefined || g.capMax === '' ? null : numOr(g.capMax, null),
      capMin: g.capMin === null || g.capMin === undefined || g.capMin === '' ? null : numOr(g.capMin, null),
      rounding: numOr(g.rounding, dg.rounding),
      autoBonusFrom: str(g.autoBonusFrom) || str(dg.autoBonusFrom) || '',
      teacherQuotaDefault: numOr(g.teacherQuotaDefault, numOr(dg.teacherQuotaDefault, 0)),
      teacherQuotas: (() => { const t = obj(g.teacherQuotas); const out = {}; Object.keys(t).forEach(k => { const n = numOr(t[k], null); if (n !== null && n >= 0) out[k] = n; }); return out; })(),
      // 以下为「积分清空」相关字段：必须在白名单里，否则保存规则时会被 merge 丢弃，导致清空失效
      countFrom: /^\d{4}-\d{2}-\d{2}$/.test(str(g.countFrom)) ? str(g.countFrom) : '',
      autoBonusHour: (() => {
        const v = g.autoBonusHour;
        if (v === null || v === undefined || v === '') return null;   // 注意不能走 numOr：Number(null)=0 会误判为 0 点
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.floor(n) : null;
      })(),
      lastResetAt: str(g.lastResetAt) || null,
      lastResetBy: str(g.lastResetBy) || '',
      // 已删除（隐藏）学生：不计分、不展示；恢复后历史分自动回来
      hiddenStudents: (() => {
        const a = g.hiddenStudents;
        return Array.isArray(a) ? Array.from(new Set(a.map(str).filter(Boolean))) : [];
      })(),
    },
    categories,
  };
}

function loadConfig(snapshot) {
  const defaults = defaultConfig(snapshot || buildSnapshot());
  const saved = readJson(CONFIG_FILE);
  return mergeConfig(defaults, saved);
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- 历史分数冻结（规则「仅前向」的核心） ----------
 * 改规则前，先用「旧规则」把当前所有事件的分数算出来并落盘冻结；
 * 之后 compute() 对已冻结事件直接取冻结值，规则再改也不回溯历史；
 * 只有「改动之后新增」的事件才用新规则计算。 */
const FROZEN_FILE = path.join(BASE_DIR, '积分冻结.json');
function loadFrozen() {
  const j = readJson(FROZEN_FILE) || {};
  return { schema: num(j.schema, 1), updatedAt: str(j.updatedAt) || null, points: obj(j.points) };
}
function saveFrozen(led) {
  ensureDir(BASE_DIR);
  const tmp = FROZEN_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(led), 'utf8');
  fs.renameSync(tmp, FROZEN_FILE);
}
/** 用给定配置计算全部事件分数，合并进冻结账本（已冻结的保持不变） */
function freezeAllPoints(snapshot, cfg) {
  const led = loadFrozen();
  const pts = led.points;
  const res = compute(snapshot, cfg, {});   // 全部范围、旧规则
  res.events.forEach(e => {
    if (!e || !e.id) return;
    if (pts[e.id] === undefined) pts[e.id] = Number(e.points) || 0;
  });
  led.schema = 1;
  led.updatedAt = new Date().toISOString();
  led.points = pts;
  saveFrozen(led);
  return { total: Object.keys(pts).length };
}

function saveConfig(incoming, who) {
  const snapshot = buildSnapshot();
  const merged = mergeConfig(defaultConfig(snapshot), incoming);
  const prev = readJson(CONFIG_FILE);
  if (prev) {
    // 1) 先用旧规则冻结当前分数，保证改规则不回溯历史
    try {
      const oldCfg = mergeConfig(defaultConfig(snapshot), prev);
      freezeAllPoints(snapshot, oldCfg);
    } catch (e) { try { console.error('冻结历史分数失败（不阻断保存）：' + e.message); } catch (e2) {} }
    // 2) 备份旧配置
    ensureDir(BACKUP_DIR);
    try {
      fs.writeFileSync(path.join(BACKUP_DIR, `积分配置_${stamp()}.json`), JSON.stringify(prev, null, 2), 'utf8');
    } catch (e) {}
  }
  merged.meta = {
    rev: numOr(obj(prev && prev.meta).rev, 0) + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: str(who) || '',
  };
  ensureDir(BASE_DIR);
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
  return merged;
}

/* ---------- 旧「边际递减」默认值迁移（仅前向生效） ----------
 * 旧默认：≤200 全额 / ≤250 减半 / >250 四分之一，且保底 1 分（导致 0.5 被抬成 1）。
 * 新默认：≤250 全额 / ≤350 减半 / >350 四分之一，不保底。
 * 迁移走 saveConfig()：先用旧规则冻结现有事件分数，再写新规则 → 已得积分不动，只影响以后。
 */
let DECAY_MIGRATED = false;
function migrateDecayRule(who) {
  if (DECAY_MIGRATED) return { changed: false };
  DECAY_MIGRATED = true;
  const prev = readJson(CONFIG_FILE);
  if (!prev || !arr(prev.categories)) return { changed: false };
  let changed = false;
  arr(prev.categories).forEach(c => {
    const d = c && c.decay;
    if (!d || !arr(d.tiers).length) return;
    const t = arr(d.tiers);
    const has = (max, f) => t.some(x => numOr(x && x.max, 0) === max && numOr(x && x.f, 1) === f);
    if (!(t.length === 3 && has(200, 1) && has(250, 0.5) && has(0, 0.25))) return;
    d.tiers = [{ max: 250, f: 1 }, { max: 350, f: 0.5 }, { max: 0, f: 0.25 }];
    if (numOr(d.minPoints, 1) === 1) d.minPoints = 0;
    changed = true;
  });
  if (!changed) return { changed: false };
  saveConfig(prev, str(who) || '系统升级：无违纪/宿舍递减改为 250/350');
  return { changed: true };
}

/**
 * 删除 / 恢复学生：只改 global.hiddenStudents，不动任何原始教学记录。
 * 隐藏后该生不计分、不出现在名单与统计里；恢复后历史分自动回来。
 */
function setStudentHidden(name, hidden, who) {
  const n = str(name);
  if (!n) throw new Error('缺少学生姓名');
  const snapshot = buildSnapshot();
  const cfg = loadConfig(snapshot);
  const set = new Set(arr(cfg.global.hiddenStudents).map(str).filter(Boolean));
  if (hidden) set.add(n); else set.delete(n);
  cfg.global.hiddenStudents = Array.from(set);
  saveConfig(cfg, str(who) || (hidden ? '删除学生' : '恢复学生'));
  return { name: n, hidden: !!hidden, hiddenStudents: cfg.global.hiddenStudents };
}

/* 访问口令（与规则配置分开存放，任何接口都不返回） */
function getCode() {
  const j = readJson(CODE_FILE);
  const code = j && j.code ? String(j.code) : '';
  return code || DEFAULT_CODE;
}

function setCode(newCode, who) {
  const code = String(newCode || '').trim();
  if (code.length < 4) throw new Error('口令至少 4 位');
  fs.writeFileSync(CODE_FILE, JSON.stringify({
    code, updatedAt: new Date().toISOString(), updatedBy: str(who) || '',
  }, null, 2), 'utf8');
  return true;
}

/* ------------------------------------------------------------------ */
/* 规则计算                                                           */
/* ------------------------------------------------------------------ */

function pointsOfEvent(cat, ev) {
  if (!cat) return { points: 0, hit: 'none' };

  // 手工调整（useRaw）：分值跟着每条记录走，不受配置里的分值影响
  if (cat.useRaw) {
    const p = Number(ev && ev.rawPoints);
    return Number.isFinite(p) ? { points: p, hit: 'raw' } : { points: 0, hit: 'nodata' };
  }

  if (cat.mode === 'items') {
    const items = arr(cat.items);
    const item = items.find(i => String(i.key) === String(ev.sub));
    if (item) {
      if (item.enabled === false) return { points: 0, hit: 'item-off' };
      return { points: num(item.points), hit: 'item' };
    }
    const fb = obj(cat.fallback);
    if (fb.enabled === false) return { points: 0, hit: 'fallback-off' };
    return { points: num(fb.points), hit: 'fallback' };
  }

  if (cat.mode === 'bands') {
    if (ev.rate === null || ev.rate === undefined || !Number.isFinite(Number(ev.rate))) {
      return { points: 0, hit: 'nodata' };
    }
    const bands = arr(cat.bands).slice().sort((a, b) => b.min - a.min);
    const b = bands.find(x => Number(ev.rate) >= Number(x.min));
    if (!b) return { points: 0, hit: 'nomatch' };
    if (b.enabled === false) return { points: 0, hit: 'band-off' };
    return { points: num(b.points), hit: `band:${b.min}` };
  }

  if (cat.mode === 'levels') {
    const lv = arr(cat.levels).find(l => String(l.level) === String(ev.sub));
    if (!lv) return { points: 0, hit: 'nomatch' };
    if (lv.enabled === false) return { points: 0, hit: 'level-off' };
    return { points: num(lv.points), hit: `level:${lv.level}` };
  }

  return { points: 0, hit: 'unknown-mode' };
}

function eventInRange(ev, from, to, catDef) {
  if (catDef && catDef.ignoreRange) return true;
  const d = ev.date;
  if (!d) return !from && !to;             // 无日期的事件只在「全部」范围里出现
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

function resolveRange(query) {
  const q = query || {};
  let from = str(q.from) || '';
  let to = str(q.to) || '';
  const preset = str(q.range) || 'all';
  if (preset !== 'custom') {
    if (preset === '7d' || preset === '30d' || preset === '90d') {
      const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
      const d = new Date();
      d.setDate(d.getDate() - (days - 1));
      const p = n => String(n).padStart(2, '0');
      from = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      to = '';
    } else { from = ''; to = ''; }
  }
  return { preset, from, to };
}

/** 递减窗口的「第几次」归组键：day / week / month / all */
function windowKeyOf(date, mode) {
  if (mode === 'all') return 'all';
  const d = str(date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d || 'nodate';
  if (mode === 'day') return d;
  if (mode === 'month') return d.slice(0, 7);
  const dt = new Date(d + 'T00:00:00');
  const dow = (dt.getDay() + 6) % 7;   // 周一 = 0
  dt.setDate(dt.getDate() - dow);
  const p = n => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/**
 * 边际递减（按学生当前总分分档）：≤250 分全额 → 250~350 打 5 折 → >350 打 2.5 折（=四分之一）。
 * 只作用于「无违纪 / 宿舍卫生」这类可重复加分；历史分数由冻结账本保护，规则变更不回溯。
 * 返回 Map<事件对象, {points}> —— 主循环直接取这里的 points（未入 map 的事件 = 全额）。
 */
function buildDecayMap(snapshot, config, range) {
  const map = new Map();
  const catDefs = new Map(CATEGORY_DEFS.map(d => [d.key, d]));
  const catCfg = new Map(arr(config.categories).map(c => [str(c.key), c]));
  const decCats = arr(config.categories).filter(c => c && c.decay && c.decay.enabled);
  if (!decCats.length) return map;

  const cs = countStart();
  const baseScore = Number(obj(config.global).baseScore) || 0;   // 总额 = 底分 + 事件分
  const totalOf = new Map();      // 每生「事件分」求和，配合底分得到当前总分（只用于分档）
  const items = [];               // 需要打折的正分事件

  snapshot.events.forEach(ev => {
    const def = catDefs.get(ev.cat);
    if (!def) return;
    if (cs && (!str(ev.date) || str(ev.date) < cs)) return;   // 清空起算日之前不参与
    if (!eventInRange(ev, range.from, range.to, def)) return;
    const cat = catCfg.get(ev.cat);
    if (!cat || cat.enabled === false) return;
    const res = pointsOfEvent(cat, ev);
    const pts = Number(res.points) || 0;
    if (!pts) return;
    totalOf.set(ev.student, (totalOf.get(ev.student) || 0) + pts);
    if (cat.decay && cat.decay.enabled && pts > 0) items.push({ ev, base: pts, cat });
  });

  // 分档：按该生「当前总分」判定——≤250 全额；250~350 减半；>350 四分之一
  const tierFactor = (tiers, score) => {
    for (const t of tiers) {
      if (t.max === 0 || score <= t.max) return t.f;
    }
    return tiers.length ? tiers[tiers.length - 1].f : 1;
  };

  items.forEach(it => {
    const tiers = arr(it.cat.decay.tiers).length ? it.cat.decay.tiers
      : [{ max: 250, f: 1 }, { max: 350, f: 0.5 }, { max: 0, f: 0.25 }];
    const minP = num(it.cat.decay.minPoints, 0);
    const score = baseScore + (totalOf.get(it.ev.student) || 0);
    const f = tierFactor(tiers, score);
    let pts = round1(it.base * f);
    if (minP > 0 && pts < minP) pts = Math.min(it.base, minP);
    if (pts !== it.base) map.set(it.ev, { points: pts });
  });

  return map;
}

/**
 * 计算：按当前规则把事件折算成积分
 * @returns {{students:Array, categoryStats:Object, totals:Object, events:Array}}
 */
function compute(snapshot, config, opts) {
  const o = opts || {};
  const range = resolveRange(o);
  const classFilter = str(o.class);
  const catDefs = new Map(CATEGORY_DEFS.map(d => [d.key, d]));
  const catCfg = new Map(arr(config.categories).map(c => [str(c.key), c]));
  const frozenMap = loadFrozen().points;   // 已冻结的历史分数：改规则也不变

  const studentMap = new Map();
  const hiddenSet = new Set(arr(obj(config.global).hiddenStudents).map(str).filter(Boolean));
  snapshot.students.forEach(s => {
    // 已删除（隐藏）学生：不计分、不进入名单与统计
    if (hiddenSet.has(str(s.name))) return;
    // 同一学生可能同时归属多个班级（如「一对一」+「文化班」），按集合匹配
    if (classFilter && !(arr(s.classes).includes(classFilter) || s.class === classFilter)) return;
    studentMap.set(s.name, {
      name: s.name, class: s.class, classes: s.classes, orphan: s.orphan,
      subjects: s.subjects, eventCount: 0,
      byCat: {}, total: 0, catCount: {},
    });
  });

  const categoryStats = {};
  CATEGORY_DEFS.forEach(d => {
    categoryStats[d.key] = {
      key: d.key, name: d.name, icon: d.icon, mode: d.mode, tone: d.tone,
      enabled: true, events: 0, students: 0, points: 0,
      studentSet: new Set(), unmatched: 0,
      subs: {}, hits: {},                    // 各子项 / 各规则命中次数（供界面展示）
    };
  });

  const scored = [];
  const decayMap = buildDecayMap(snapshot, config, range);
  const cs = countStart();

  snapshot.events.forEach(ev => {
    const def = catDefs.get(ev.cat);
    if (!def) return;
    // 积分清空：起算日之前（或无日期）的事件不计分，历史数据保留可回退
    if (cs && (!str(ev.date) || str(ev.date) < cs)) return;
    if (!eventInRange(ev, range.from, range.to, def)) return;
    const stu = studentMap.get(ev.student);
    if (!stu) return;

    const cat = catCfg.get(ev.cat);
    const st = categoryStats[ev.cat];
    const res = pointsOfEvent(cat, ev);
    const fp = frozenMap[ev.id];
    const isFrozen = fp !== undefined && fp !== null;
    // 冻结事件：分数永远取冻结值（历史不改）；新事件才按当前规则计算
    const counted = isFrozen ? true : !!(cat && cat.enabled !== false);
    const decayed = decayMap.get(ev);
    const pts = isFrozen ? (Number(fp) || 0) : (counted ? (decayed ? decayed.points : res.points) : 0);

    st.events += 1;
    st.studentSet.add(ev.student);
    st.subs[ev.sub] = (st.subs[ev.sub] || 0) + 1;
    st.hits[res.hit] = (st.hits[res.hit] || 0) + 1;
    if (counted) {
      st.points += pts;
      if (res.hit === 'fallback' || res.hit === 'nomatch') st.unmatched += 1;
    }

    stu.eventCount += 1;
    if (counted) {
      stu.byCat[ev.cat] = num(stu.byCat[ev.cat]) + pts;
      stu.catCount[ev.cat] = num(stu.catCount[ev.cat]) + 1;
      stu.total += pts;
    }

    scored.push({ ...ev, points: pts, hit: res.hit, enabled: counted });
  });

  const g = obj(config.global);
  const base = num(g.baseScore);
  const capMax = g.capMax === null || g.capMax === undefined ? null : num(g.capMax, null);
  const capMin = g.capMin === null || g.capMin === undefined ? null : num(g.capMin, null);

  const students = Array.from(studentMap.values()).map(s => {
    let total = base + s.total;
    if (capMax !== null && total > capMax) total = capMax;
    if (capMin !== null && total < capMin) total = capMin;
    return {
      name: s.name, class: s.class, classes: s.classes, orphan: s.orphan, subjects: s.subjects,
      eventCount: s.eventCount,
      byCat: Object.fromEntries(Object.entries(s.byCat).map(([k, v]) => [k, round1(v)])),
      catCount: s.catCount,
      raw: round1(s.total),
      total: round1(total),
    };
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh'));

  CATEGORY_DEFS.forEach(d => { categoryStats[d.key].students = categoryStats[d.key].studentSet.size; });
  Object.values(categoryStats).forEach(st => { st.points = round1(st.points); st.studentSet = undefined; });

  const enabledCats = arr(config.categories).filter(c => c.enabled !== false && !c.unknown).length;
  const totals = {
    students: students.length,
    events: scored.length,
    points: round1(students.reduce((n, s) => n + s.total, 0)),
    avg: students.length ? round1(students.reduce((n, s) => n + s.total, 0) / students.length) : 0,
    enabledCategories: enabledCats,
    max: students.length ? students[0].total : 0,
    min: students.length ? students[students.length - 1].total : 0,
    posCount: students.filter(s => s.total > 0).length,
    negCount: students.filter(s => s.total < 0).length,
  };

  return {
    range: { ...range, class: classFilter },
    categoryStats,
    students,
    totals,
    events: scored,
  };
}

/* ------------------------------------------------------------------ */
/* 试算明细（某学生各类别来源）                                       */
/* ------------------------------------------------------------------ */

function studentDetail(snapshot, config, name, opts) {
  const res = compute(snapshot, config, opts);
  const stu = res.students.find(s => s.name === name);
  if (!stu) return null;
  const rows = res.events.filter(e => e.student === name)
    .sort((a, b) => str(b.date).localeCompare(str(a.date)));
  return { student: stu, rows, range: res.range };
}

/**
 * 近 N 天冲分榜：按学生统计近 N 天「净增」（加分合计 − 扣分合计，与总表同一事件口径），
 * 只有净增 > 0 的学生上榜，取前 limit 名。
 * @returns {{days:number, list:Array<{name:string, points:number}>}}
 */
function weekTop(opts) {
  const o = opts || {};
  const days = Math.max(1, Math.min(90, Number(o.days) || 7));
  const limit = Math.max(1, Math.min(20, Number(o.limit) || 5));
  const snapshot = buildSnapshot();
  const config = loadConfig(snapshot);
  const res = compute(snapshot, config, { range: String(days) + 'd' });
  const byName = new Map();
  res.events.forEach(e => {
    if (!e.enabled) return;
    byName.set(e.student, (byName.get(e.student) || 0) + e.points);
  });
  const list = Array.from(byName.entries())
    .filter(([, p]) => p > 0)
    .map(([name, points]) => ({ name, points: round1(points) }))
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'zh'))
    .slice(0, limit);
  return { days, list };
}

/**
 * 积分清空：把所有学生的积分归零，并从当天起重新累计。
 * 做法是「软清空」——不删除任何记录，只把计分起算日 `global.countFrom` 设为今天，
 * 同时在一致条件下把自动奖励起始日 `autoBonusFrom` 也设为今天（避免补算）；
 * 历史事件仍保留，把 countFrom 改回空串即可完整恢复。
 * @param {{who?:string}} opts
 */
function resetPoints(opts) {
  const o = opts || {};
  const who = str(o.who) || '积分管理后台';
  const snapshot = buildSnapshot(true);
  const cfg = loadConfig(snapshot);
  const before = compute(snapshot, cfg);
  const beforeTotal = round1(before.students.reduce((a, b) => a + (Number(b.total) || 0), 0));
  const today = todayStr();

  const prev = readJson(CONFIG_FILE) || {};
  ensureDir(BACKUP_DIR);
  let backup = '';
  try {
    backup = `积分配置_清空前_${stamp()}.json`;
    fs.writeFileSync(path.join(BACKUP_DIR, backup), JSON.stringify(prev, null, 2), 'utf8');
  } catch (e) { backup = ''; }

  const next = JSON.parse(JSON.stringify(prev || {}));
  if (!next.global || typeof next.global !== 'object') next.global = {};
  next.global.countFrom = today;
  next.global.autoBonusFrom = today;
  next.global.baseScore = 10;          // 清空后每人从 10 分起步（保底分）
  next.global.lastResetAt = new Date().toISOString();
  next.global.lastResetBy = who;
  if (!next.meta || typeof next.meta !== 'object') next.meta = {};
  next.meta.rev = num(next.meta.rev, 0) + 1;
  next.meta.updatedAt = new Date().toISOString();
  next.meta.updatedBy = who;

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  clearCache();

  return {
    countFrom: today,
    backup,
    before: { students: before.students.length, total: beforeTotal, events: before.events.length },
    who,
  };
}

/* ------------------------------------------------------------------ */
/* 采集归档（仅写本目录）                                             */
/* ------------------------------------------------------------------ */

function saveArchive(config) {
  const snapshot = buildSnapshot(true);
  const res = compute(snapshot, config, { range: 'all' });
  ensureDir(ARCHIVE_DIR);
  const payload = {
    archivedAt: new Date().toISOString(),
    generatedAt: snapshot.generatedAt,
    files: snapshot.files,
    counts: snapshot.counts,
    totals: res.totals,
    categoryStats: res.categoryStats,
    students: res.students,
    config: { meta: config.meta, global: config.global },
  };
  const file = path.join(ARCHIVE_DIR, `采集快照_${stamp()}.json`);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return { file: path.basename(file), totals: res.totals };
}

function listArchives(limit) {
  try {
    return fs.readdirSync(ARCHIVE_DIR)
      .filter(f => /^采集快照_.*\.json$/.test(f))
      .sort().reverse().slice(0, limit || 10)
      .map(f => {
        const st = fs.statSync(path.join(ARCHIVE_DIR, f));
        return { name: f, size: st.size, mtime: st.mtime.toISOString() };
      });
  } catch (e) { return []; }
}

module.exports = {
  migrateDecayRule,
  BASE_DIR, ROOT, CONFIG_FILE, CODE_FILE, BACKUP_DIR, ARCHIVE_DIR, MANUAL_FILE,
  CATEGORY_DEFS, HW_STATUS, RANGE_PRESETS, DEFAULT_CODE, MANUAL_REASONS,
  buildSnapshot, clearCache, defaultConfig, mergeConfig, loadConfig, saveConfig,
  setStudentHidden,
  getCode, setCode, compute, pointsOfEvent, studentDetail, saveArchive, listArchives,
  moduleNames, subjectFiles, resolveRange, weekTop,
  countStart, resetPoints,
  teacherQuotaInfo, setTeacherQuota, teacherQuotaList,
  readManual, loadManualDoc, addManual, removeManual, listManual,
};
