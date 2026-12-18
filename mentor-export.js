/*
 * ============================================================================
 *  mentor-export.js —— 导师数据导出（仅管理员）
 *
 *  职责：把「某位导师的导师系统使用数据」与该导师名下学生的全部在校数据聚合，
 *        按「每位学生一份文件」的形式打成 ZIP 下载（含导师汇总页 + 说明）。
 *
 *  数据来源：
 *    · 导师共享文件 教学数据_导师.json           —— 导师名单/关注关系/学风/建档/照片
 *    · 导师私有文件 教学数据_导师_<姓名>.json     —— 过程记录/交流/家校/协同/跟进/周小结
 *    · 各学科数据   教学数据_<学科>.json          —— 成绩/阶段测试/作业/积分/知识点/学科记录
 *
 *  设计约定：本模块只做「读数据 + 拼 HTML + 打 ZIP」，不碰 HTTP 与权限；
 *           路由与管理员校验留在 server.js。
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let D = null;   // 依赖：{ JX, SUBJECTS, subjectOrderIndex, MENTOR_DATA_FILE, PHOTOS_DIR, HTML_FILE, ROOT }

function init(deps) { D = deps || {}; }

/* ---------------- 基础工具 ---------------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** 安全文件名（去掉 Windows 非法字符） */
function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\r\n]/g, '_').trim() || '未命名';
}

function pad(n) { return String(n).padStart(2, '0'); }

/** 时间戳 / 日期字符串 → 'YYYY-MM-DD HH:mm' */
function fmtTime(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') {
    const d = new Date(v);
    if (isNaN(d)) return '';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return String(v);
}

function todayLabel() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function arr(v) { return Array.isArray(v) ? v : []; }
function obj(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }

/* ---------------- 学科数据读取（带知识板块中文名） ---------------- */
let _subjectCache = null;
function subjectFiles() {
  if (!_subjectCache) _subjectCache = obj(D.SUBJECTS);
  return _subjectCache;
}

function readJson(file) {
  try {
    const cached = D.JX ? D.JX.readFile(file) : null;
    if (cached && typeof cached === 'object') return cached;
  } catch (e) { /* ignore */ }
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { /* ignore */ }
  return null;
}

/**
 * 知识点板块 id → 中文名。
 * 板块定义只存在前端 教学管理系统.html 的 KNOWLEDGE_MODULES 里（各学科可被用户改过则存于 meta），
 * 这里从页面里解析一遍并缓存，避免服务端再维护一份容易不同步的副本。
 */
let _kmCache = null;
function knowledgeNames() {
  if (_kmCache) return _kmCache;
  _kmCache = {};
  try {
    const html = fs.readFileSync(D.HTML_FILE, 'utf8');
    const m = html.match(/const KNOWLEDGE_MODULES = \{([\s\S]*?)\n\};/);
    if (m) {
      // 用 Function 求值该对象字面量（只含静态字符串，不执行外部输入）
      const mods = new Function('return {' + m[1] + '};')();
      Object.keys(mods || {}).forEach(key => {
        const map = {};
        arr(mods[key]).forEach(x => { if (x && x.id) map[x.id] = x.name || x.id; });
        _kmCache[key] = map;
      });
    }
  } catch (e) { _kmCache = {}; }
  return _kmCache;
}

/** 某学生在所有学科的明细（成绩/测试/作业/积分/知识点/学科记录） */
function subjectsOf(name) {
  const out = [];
  const km = knowledgeNames();
  Object.entries(subjectFiles()).forEach(([key, s]) => {
    if (!s || !s.file) return;
    const d = readJson(s.file);
    if (!d) return;
    const st = arr(d.students).find(x => x && x.name === name);
    if (!st) return;
    const sid = st.id;
    const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));

    const exams = arr(d.exams).slice().sort(byDate).map(ex => {
      const r = arr(ex.records).find(x => x && x.studentId === sid);
      if (!r) return null;
      return { name: ex.name || '', date: ex.date || '', score: r.score == null ? null : r.score, fullScore: ex.fullScore == null ? null : ex.fullScore };
    }).filter(Boolean);

    const quizs = arr(d.quizs).slice().sort(byDate).map(qz => {
      const r = arr(qz.records).find(x => x && x.studentId === sid);
      if (!r) return null;
      return { name: qz.name || '', date: qz.date || '', score: r.score == null ? null : r.score, fullScore: qz.fullScore == null ? null : qz.fullScore };
    }).filter(Boolean);

    const homework = arr(d.homeworks).slice().sort(byDate).map(h => {
      const status = obj(h.records)[sid];
      const score = obj(h.scores)[sid];
      if (status == null && score == null) return null;
      return { title: h.title || '', date: h.date || '', status: status == null ? '' : status, score: score == null ? null : score };
    }).filter(Boolean);

    const points = arr(d.points).filter(p => p && p.studentId === sid).sort(byDate)
      .map(p => ({ date: p.date || '', type: p.type || '', points: Number(p.points) || 0, note: p.note || '' }));
    const pointsTotal = points.reduce((sum, p) => sum + p.points, 0);

    const stages = arr(d.pointStages).map(stage => {
      const recs = arr(stage.records).filter(p => p && p.studentId === sid);
      const comment = obj(stage.studentComments)[sid] || '';
      if (!recs.length && !comment) return null;
      const total = recs.reduce((sum, p) => sum + (Number(p.points) || 0), 0);
      return { name: stage.name || '', clearedDate: stage.clearedDate || '', total, comment };
    }).filter(Boolean);

    // 知识点掌握（板块 id → 等级 1-5）
    const kRaw = obj(obj(d.knowledge)[sid]);
    const nameMap = km[key] || {};
    const knowledge = Object.keys(kRaw).map(k => ({
      id: k, label: nameMap[k] || k, level: Number(kRaw[k]) || 0,
    })).sort((a, b) => b.level - a.level);

    // 学科老师对学生的情况记录
    const notes = arr(d.notes).filter(n => n && n.studentId === sid)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .map(n => ({ date: n.date || '', content: n.content || '' }));

    out.push({
      key, label: s.label || key, class: st.class || '',
      exams, quizs, homework, points, pointsTotal, stages, knowledge, notes,
    });
  });
  out.sort((a, b) => {
    const f = D.subjectOrderIndex || (() => 0);
    return f(a.label) - f(b.label);
  });
  return out;
}

/* ---------------- 导师数据聚合 ---------------- */
const REC_KEYS = ['processRecords', 'communicateRecords', 'familyRecords', 'subjectSyncRecords'];

/** 该导师名下所有学生（关注关系 + 各类记录里出现的学生 + 照片里的学生），去重排序 */
function studentPool(shared, priv, teacher) {
  const set = new Set();
  arr(obj(shared.focusedStudents)[teacher]).forEach(n => { if (n) set.add(String(n)); });
  // 私有文件按账号独立存放 → 文件里的记录全部归该导师。
  // 历史数据里 teacher 字段存在脏值（如含 U+FFFD 的乱码名），不能拿它过滤，否则会漏记录。
  REC_KEYS.forEach(k => arr(priv[k]).forEach(r => { if (r && r.student) set.add(String(r.student)); }));
  arr(priv.followups).forEach(f => { if (f && f.student) set.add(String(f.student)); });
  arr(shared.photos).forEach(p => {
    if (!p || p.teacher !== teacher) return;
    if (p.student) set.add(String(p.student));
    arr(p.students).forEach(n => { if (n) set.add(String(n)); });
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh'));
}

/** 该导师名下、与某学生相关的各类记录 */
function mentorRecordsOf(priv, teacher, name) {
  const mine = (arr(priv.processRecords)).filter(r => r && r.student === name);
  const comm = (arr(priv.communicateRecords)).filter(r => r && r.student === name);
  const fam = (arr(priv.familyRecords)).filter(r => r && r.student === name);
  const subj = (arr(priv.subjectSyncRecords)).filter(r => r && r.student === name);
  const followups = (arr(priv.followups)).filter(f => f && f.student === name);
  const weekly = (arr(priv.weeklySummaries)).filter(w => w && String(w.summary || '').indexOf(name) >= 0);
  return { process: mine, communicate: comm, family: fam, subjectSync: subj, followups, weekly };
}

/** 其他导师对该生的记录条数（只给数量，不展开正文） */
function otherMentorCounts(shared, teacher, name, students) {
  const out = [];
  const countIn = (file, k) => {
    const p = readJson(file) || {};
    return arr(p[k]).filter(r => r && r.student === name).length;
  };
  arr(students).forEach(t => {
    if (!t || t === teacher) return;
    const f = D.mentorPrivateFile ? D.mentorPrivateFile(t) : null;
    if (!f) return;
    let total = 0;
    REC_KEYS.forEach(k => { total += countIn(f, k); });
    total += countIn(f, 'followups');
    if (total > 0) out.push({ teacher: t, total });
  });  return out.sort((a, b) => b.total - a.total);
}

/** 与学生相关的学风记录（违纪 / 迟到 / 巡堂） */
function disciplineOf(shared, name) {
  const dis = obj(shared.discipline);
  const violations = arr(dis.violations).filter(v => v && v.student === name)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  const lateMap = obj(obj(dis.late)[name]);
  const late = Object.keys(lateMap).sort().map(date => ({ date, periods: arr(lateMap[date]) }));
  const patrols = arr(dis.patrols).filter(p => p && String(p.content || '').indexOf(name) >= 0)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  return { violations, late, patrols };
}

function photosOf(shared, teacher, name) {
  return arr(shared.photos).filter(p => {
    if (!p || p.teacher !== teacher) return false;
    if (p.student === name) return true;
    return arr(p.students).indexOf(name) >= 0;
  });
}

/** 单张照片 → data URI（≤1.5MB 才内嵌，避免导出包过大） */
function photoDataUri(p) {
  try {
    const img = String(p.image || '');
    const fn = img.split('/').pop();
    if (!fn || !D.PHOTOS_DIR) return null;
    const file = path.join(D.PHOTOS_DIR, fn);
    const st = fs.statSync(file);
    if (st.size > 1.5 * 1024 * 1024) return null;
    const ext = (path.extname(fn).replace('.', '') || 'png').toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch (e) { return null; }
}

/** 履职统计（与前端监督查询同口径） */
function teacherStats(shared, priv, teacher) {
  const focused = arr(obj(shared.focusedStudents)[teacher]);
  const all = [];
  REC_KEYS.forEach(k => arr(priv[k]).forEach(r => { if (r) all.push(r); }));
  const ts = r => {
    if (r && r.ts) return r.ts;
    if (r && r.time) { const d = new Date(r.time); if (!isNaN(d)) return d.getTime(); }
    return null;
  };
  const now = Date.now();
  const recentStart = now - 7 * 24 * 3600 * 1000;
  const recent = all.filter(r => { const t = ts(r); return t != null && t >= recentStart; }).length;
  let lastTs = 0, lastLabel = '';
  all.forEach(r => { const t = ts(r); if (t && t > lastTs) { lastTs = t; lastLabel = r.time || ''; } });
  const daysSince = lastTs ? Math.floor((now - lastTs) / (24 * 3600 * 1000)) : null;
  let level, levelLabel;
  if (focused.length === 0) { level = 'red'; levelLabel = '无关注学生'; }
  else if (all.length === 0) { level = 'red'; levelLabel = '未开始记录'; }
  else if (daysSince != null && daysSince > 5) { level = 'warn'; levelLabel = '记录停滞'; }
  else { level = 'ok'; levelLabel = '正常'; }
  const followups = arr(priv.followups).filter(f => !!f);
  const weekly = arr(priv.weeklySummaries).filter(w => !!w);
  const photos = arr(shared.photos).filter(p => p && p.teacher === teacher);
  const cnt = k => arr(priv[k]).filter(r => !!r).length;
  return {
    focusedCount: focused.length,
    process: cnt('processRecords'), communicate: cnt('communicateRecords'),
    family: cnt('familyRecords'), subjectSync: cnt('subjectSyncRecords'),
    total: all.length, recent7: recent,
    lastUpdate: lastLabel, daysSince, level, levelLabel,
    followupCount: followups.length,
    followupActive: followups.filter(f => f.status !== 'closed').length,
    weeklyCount: weekly.length, photoCount: photos.length,
  };
}

/**
 * 全体导师履职监督数据（管理员视角）。
 *
 * 为什么需要它：导师的过程记录/交流/家校/协同/跟进/周小结都存在**按账号私有文件**里，
 * 管理员登录 /api/mentor 只能拿到自己的私有记录（全是 0 条），
 * 前端「导师监督查询」若按 DATA 统计，会把所有导师都算成「未开始记录」。
 * 所以由服务端逐位读私有文件后统一聚合给前端。
 *
 * 口径（与前端原一致，只把「记录归属」改成以文件归属为准）：
 *   · 关注学生数 = shared.focusedStudents[导师]
 *   · 四类记录 = 该导师私有文件里的条目（历史数据有 teacher 字段乱码，不能按字段过滤）
 *   · 最近更新 = 四类记录中 ts/time 最大值；> 5 天未更新 → 记录停滞
 *   · 无关注学生 / 无任何记录 → 需关注
 */
function buildSupervision() {
  const shared = readJson(D.MENTOR_DATA_FILE) || {};
  const teachers = Object.keys(obj(shared.teachers))
    .filter(n => n && n !== D.ADMIN_ACCOUNT && n !== D.DISCIPLINE_ACCOUNT)
    .sort((a, b) => a.localeCompare(b, 'zh'));
  const now = Date.now();
  const DAY = 86400000;
  const recentStart = now - 7 * DAY;
  const tsOf = r => {
    if (r && r.ts) return r.ts;
    if (r && r.time) { const d = new Date(r.time); if (!isNaN(d)) return d.getTime(); }
    return null;
  };

  const list = teachers.map(t => {
    const priv = (D.readMentorPrivate ? D.readMentorPrivate(t) : null) || {};
    const focused = arr(obj(shared.focusedStudents)[t]);
    const group = {};
    REC_KEYS.forEach(k => { group[k] = arr(priv[k]).filter(r => r && typeof r === 'object'); });
    const followups = arr(priv.followups).filter(f => f && typeof f === 'object');
    const weekly = arr(priv.weeklySummaries).filter(w => w && typeof w === 'object');
    const all = REC_KEYS.reduce((acc, k) => acc.concat(group[k]), []);
    const recent = arr => arr.filter(r => { const t2 = tsOf(r); return t2 != null && t2 >= recentStart; }).length;

    let lastTs = 0, lastLabel = '';
    all.forEach(r => { const t2 = tsOf(r); if (t2 && t2 > lastTs) { lastTs = t2; lastLabel = r.time || ''; } });
    const daysSince = lastTs ? Math.floor((now - lastTs) / DAY) : null;

    let level, levelLabel;
    if (focused.length === 0) { level = 'red'; levelLabel = '无关注学生'; }
    else if (all.length === 0) { level = 'red'; levelLabel = '未开始记录'; }
    else if (daysSince != null && daysSince > 5) { level = 'warn'; levelLabel = '记录停滞'; }
    else { level = 'ok'; levelLabel = '正常'; }

    const stats = {
      teacher: t,
      focusedCount: focused.length,
      focused: focused,
      obsCount: group.processRecords.length,
      commCount: group.communicateRecords.length,
      famCount: group.familyRecords.length,
      subjCount: group.subjectSyncRecords.length,
      obsRecent: recent(group.processRecords),
      commRecent: recent(group.communicateRecords),
      famRecent: recent(group.familyRecords),
      subjRecent: recent(group.subjectSyncRecords),
      followupCount: followups.length,
      followupActive: followups.filter(f => f.status !== 'closed').length,
      weeklyCount: weekly.length,
      totalRecords: all.length,
      lastUpdate: lastLabel,
      daysSince, level, levelLabel,
    };
    // 详情页只用到「学生 / 时间」，返回精简记录即可（避免整包体积过大）
    const slim = r => ({ student: r.student || '', time: r.time || '', ts: tsOf(r), summary: String(r.summary || r.content || r.note || '').slice(0, 120) });
    const records = {
      processRecords: group.processRecords.map(slim),
      communicateRecords: group.communicateRecords.map(slim),
      familyRecords: group.familyRecords.map(slim),
      subjectSyncRecords: group.subjectSyncRecords.map(slim),
      followups: followups.map(f => ({ student: f.student || '', time: f.time || '', ts: tsOf(f), status: f.status || '', title: String(f.title || f.content || '').slice(0, 120) })),
    };
    return { stats, records };
  });

  return {
    teachers: list.map(x => x.stats),
    records: list.reduce((acc, x) => { acc[x.stats.teacher] = x.records; return acc; }, {}),
    generatedAt: Date.now(),
  };
}

/** 账号使用情况（登录/在线/录入量等，来自 usagecore；无统计时返回 null） */
function usageOf(account) {
  try {
    if (!D.UC || typeof D.UC.aggregate !== 'function') return null;
    const s = D.UC.aggregate(account, null) || {};
    return {
      logins: s.logins || 0,
      fails: s.fails || 0,
      onlineHours: Math.round((s.onlineMs || 0) / 360000) / 10,   // 毫秒 → 小时（1 位小数）
      submits: s.submits || 0,
      inputChars: s.inputChars || 0,
      records: s.records || 0,
      aiCalls: s.aiCalls || 0,
      mails: s.mails || 0,
      activeDays: s.activeDays || 0,
    };
  } catch (e) { return null; }
}

/**
 * 汇总一位导师的完整导出数据。
 * @param {string} teacher 导师姓名（账号）
 * @param {string[]} [only] 只导出这些学生（不传则全部）
 */
function buildBundle(teacher, only) {
  const shared = readJson(D.MENTOR_DATA_FILE) || {};
  const priv = (D.readMentorPrivate ? D.readMentorPrivate(teacher) : null) || {};
  const pool = studentPool(shared, priv, teacher);
  const picked = arr(only).length ? pool.filter(n => only.indexOf(n) >= 0) : pool;
  const teacherList = Object.keys(obj(shared.teachers));

  const students = picked.map(name => {
    const subjects = subjectsOf(name);
    const recs = mentorRecordsOf(priv, teacher, name);
    return {
      name,
      classes: Array.from(new Set(subjects.map(s => s.class).filter(Boolean))),
      subjects,
      discipline: disciplineOf(shared, name),
      archive: obj(obj(shared.personalArchive).initial)[name] || null,
      photos: photosOf(shared, teacher, name),
      mentorRecords: recs,
      otherMentors: otherMentorCounts(shared, teacher, name, teacherList),
      stats: {
        examCount: subjects.reduce((n, s) => n + s.exams.length, 0),
        hwTotal: subjects.reduce((n, s) => n + s.homework.length, 0),
        hwMiss: subjects.reduce((n, s) => n + s.homework.filter(h => h.status === 'miss' || h.status === 'absent').length, 0),
        hwPoor: subjects.reduce((n, s) => n + s.homework.filter(h => h.status === 'poor').length, 0),
        pointsTotal: subjects.reduce((n, s) => n + s.pointsTotal, 0),
        violationCount: disciplineOf(shared, name).violations.length,
        lateCount: disciplineOf(shared, name).late.length,
        recordCount: recs.process.length + recs.communicate.length + recs.family.length + recs.subjectSync.length,
        followupCount: recs.followups.length,
      },
    };
  });

  return {
    ok: true,
    teacher,
    generatedAt: new Date().toISOString(),
    generatedLabel: todayLabel(),
    teacherData: {
      createdAt: fmtTime(obj(obj(shared.teachers)[teacher]).createdAt),
      focused: arr(obj(shared.focusedStudents)[teacher]),
      processRecords: arr(priv.processRecords),
      communicateRecords: arr(priv.communicateRecords),
      familyRecords: arr(priv.familyRecords),
      subjectSyncRecords: arr(priv.subjectSyncRecords),
      followups: arr(priv.followups),
      weeklySummaries: arr(priv.weeklySummaries),
      photos: arr(shared.photos).filter(p => p && p.teacher === teacher),
    },
    stats: teacherStats(shared, priv, teacher),
    usage: usageOf(teacher),
    students,
  };
}

/* ---------------- HTML 渲染 ---------------- */
const STYLE = `
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:28px 34px 60px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:#1f2937;font-size:13px;line-height:1.7;background:#fff}
  h1{font-size:21px;margin:0 0 4px}
  h2{font-size:15px;margin:24px 0 8px;padding-left:9px;border-left:4px solid #2e5bff}
  h3{font-size:13.5px;margin:16px 0 6px;color:#374151}
  .meta{color:#6b7280;font-size:12px;margin-bottom:16px}
  table{width:100%;border-collapse:collapse;margin:6px 0 12px;font-size:12.4px}
  th,td{border:1px solid #e5e7eb;padding:5px 8px;text-align:left;vertical-align:top}
  th{background:#f3f6ff;font-weight:600;color:#374151}
  tr:nth-child(even) td{background:#fbfcff}
  .kv{display:grid;grid-template-columns:110px 1fr;gap:2px 10px;font-size:12.8px}
  .kv .k{color:#6b7280}
  .cards{display:flex;flex-wrap:wrap;gap:10px;margin:10px 0 4px}
  .card{border:1px solid #e5e7eb;border-radius:10px;padding:9px 14px;min-width:104px}
  .card .n{font-size:18px;font-weight:700;color:#2e5bff}
  .card .t{font-size:11.5px;color:#6b7280}
  .tag{display:inline-block;padding:1px 8px;border-radius:20px;font-size:11.5px;background:#eef2ff;color:#3730a3}
  .muted{color:#9ca3af}
  .empty{color:#9ca3af;font-size:12px;padding:6px 2px}
  .sec{border-top:1px dashed #e5e7eb;margin-top:22px;padding-top:6px}
  .photo{display:inline-block;margin:6px 10px 6px 0;text-align:center;font-size:11.5px;color:#6b7280}
  .photo img{max-width:220px;max-height:180px;border:1px solid #e5e7eb;border-radius:8px;display:block}
  .lv{font-weight:700}
  .lv5{color:#16a34a}.lv4{color:#0ea5e9}.lv3{color:#d97706}.lv2{color:#dc2626}.lv1{color:#b91c1c}
  .footer{margin-top:34px;color:#9ca3af;font-size:11.5px;text-align:center}
  @media print{ body{padding:0} h2{page-break-after:avoid} table{page-break-inside:auto} tr{page-break-inside:avoid} .sec{page-break-before:auto} }
</style>`;

function page(title, body) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(title)}</title>${STYLE}</head><body>${body}
<div class="footer">由导师管理系统导出 · ${esc(todayLabel())}</div></body></html>`;
}

function card(n, t) { return `<div class="card"><div class="n">${esc(n)}</div><div class="t">${esc(t)}</div></div>`; }

function emptyRow(cols, text) {
  return `<tr><td colspan="${cols}" class="empty">${esc(text || '暂无记录')}</td></tr>`;
}

const ST_LABEL = { excellent: '优秀', done: '按时', poor: '较差', miss: '缺交', absent: '缺交', late: '补交', leave: '请假' };
const TYPE_LABEL = { draw: '回答问题', class: '课堂评估', extra: '额外加分', homework: '作业加分' };

function lvClass(l) { return 'lv' + Math.max(1, Math.min(5, Number(l) || 1)); }

/** 导师汇总页 */
function renderTeacherHtml(b) {
  const t = b.teacher, st = b.stats, td = b.teacherData;
  const recTable = (rows, cols, render, emptyText) => {
    if (!rows.length) return `<div class="empty">${esc(emptyText || '暂无记录')}</div>`;
    return `<table><thead><tr>${cols.map(c => `<th${c.w ? ` style="width:${c.w}"` : ''}>${esc(c.t)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(render).join('')}</tbody></table>`;
  };

  const studentRows = b.students.map((s, i) => `<tr>
    <td>${i + 1}</td><td><b>${esc(s.name)}</b></td><td>${esc(s.classes.join(' / ') || '—')}</td>
    <td>${s.stats.recordCount}</td><td>${s.stats.followupCount}</td>
    <td>${s.stats.examCount}</td><td>${s.stats.hwTotal}</td><td>${s.stats.hwMiss}</td>
    <td>${s.stats.pointsTotal}</td><td>${s.stats.violationCount} / ${s.stats.lateCount}</td>
  </tr>`).join('');

  return page(`导师数据_${t}`, `
<h1>导师系统数据导出 · ${esc(t)}</h1>
<div class="meta">导出时间：${esc(fmtTime(Date.now()))} ｜ 关注学生 ${b.students.length} 人 ｜ 履职状态：${esc(st.levelLabel)}${st.lastUpdate ? `（最近记录 ${esc(st.lastUpdate)}）` : ''}</div>

<div class="cards">
  ${card(st.focusedCount, '关注学生')}
  ${card(st.total, '记录总数')}
  ${card(st.recent7, '近 7 天记录')}
  ${card(st.followupCount, '跟进事项')}
  ${card(st.followupActive, '进行中')}
  ${card(st.weeklyCount, '周小结')}
  ${card(st.photoCount, '沟通照片')}
</div>

<h2>一、记录构成</h2>
<table><thead><tr><th>日常观察</th><th>学生交流</th><th>家校沟通</th><th>学科协同</th><th>合计</th></tr></thead>
<tbody><tr><td>${st.process}</td><td>${st.communicate}</td><td>${st.family}</td><td>${st.subjectSync}</td><td><b>${st.total}</b></td></tr></tbody></table>

<h2>二、关注学生一览</h2>
${b.students.length ? `<table><thead><tr><th style="width:34px">#</th><th>学生</th><th>班级</th><th>导师记录</th><th>跟进</th><th>考试</th><th>作业</th><th>其中缺交</th><th>积分</th><th>违纪/迟到</th></tr></thead>
<tbody>${studentRows}</tbody></table>` : '<div class="empty">该导师暂无关注学生</div>'}
<div class="muted" style="font-size:11.5px">每位学生的完整资料（各科成绩/作业/积分/知识点、学风记录、与导师的全部谈话与跟进）见压缩包内「学生」文件夹，一学生一份。</div>

<h2>三、日常观察（过程记录）</h2>
${recTable(td.processRecords, [{ t: '日期', w: '90px' }, { t: '学生', w: '80px' }, { t: '事件' }, { t: '过程' }],
    r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.student)}</td><td>${esc(r.event || '')}</td><td>${esc(r.process || '')}</td></tr>`)}

<h2>四、学生交流</h2>
${recTable(td.communicateRecords, [{ t: '日期', w: '90px' }, { t: '学生', w: '80px' }, { t: '内容' }],
    r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.student)}</td><td>${esc(r.content || '')}</td></tr>`)}

<h2>五、家校沟通</h2>
${recTable(td.familyRecords, [{ t: '日期', w: '90px' }, { t: '学生', w: '80px' }, { t: '内容' }],
    r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.student)}</td><td>${esc(r.content || '')}</td></tr>`)}

<h2>六、学科协同</h2>
${recTable(td.subjectSyncRecords, [{ t: '日期', w: '90px' }, { t: '学生', w: '80px' }, { t: '学科', w: '70px' }, { t: '内容' }],
    r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.student)}</td><td>${esc(r.subject || '')}</td><td>${esc(r.content || '')}</td></tr>`)}

<h2>七、跟进事项</h2>
${recTable(td.followups, [{ t: '创建', w: '84px' }, { t: '学生', w: '72px' }, { t: '事项' }, { t: '措施/进展' }, { t: '状态', w: '76px' }],
    f => `<tr><td>${esc(fmtTime(f.time))}</td><td>${esc(f.student)}</td>
      <td><b>${esc(f.title || '')}</b>${f.content ? `<br><span class="muted">${esc(f.content)}</span>` : ''}</td>
      <td>${esc(f.measures || f.progress || f.evaluation || '')}${f.expectation ? `<br><span class="muted">期望：${esc(f.expectation)}</span>` : ''}</td>
      <td>${f.status === 'closed' ? '已关闭' + (f.closedResult ? `<br><span class="muted">${esc(f.closedResult)}</span>` : '') : '进行中'}</td></tr>`)}

<h2>八、周小结</h2>
${recTable(td.weeklySummaries, [{ t: '周次', w: '170px' }, { t: '小结' }],
    w => `<tr><td>${esc(w.week || '')}<br><span class="muted">${esc((w.weekStart || '') + ' ~ ' + (w.weekEnd || ''))}</span></td>
      <td style="white-space:pre-wrap">${esc(w.summary || '')}</td></tr>`)}

<h2>九、沟通照片</h2>
${td.photos.length ? `<table><thead><tr><th style="width:90px">日期</th><th style="width:80px">学生</th><th>备注</th><th style="width:120px">文件</th></tr></thead><tbody>
  ${td.photos.map(p => `<tr><td>${esc(fmtTime(p.time))}</td><td>${esc(p.student || arr(p.students).join('、'))}</td><td>${esc(p.note || '')}</td><td class="muted">${esc(String(p.image || '').split('/').pop())}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">暂无照片</div>'}

<h2>十、账号使用情况（系统累计）</h2>
${b.usage ? `<table><thead><tr><th>登录次数</th><th>登录失败</th><th>累计在线</th><th>提交次数</th><th>录入字数</th><th>记录条数</th><th>AI 调用</th><th>活跃天数</th></tr></thead>
<tbody><tr>
  <td>${b.usage.logins}</td><td>${b.usage.fails}</td><td>${b.usage.onlineHours} 小时</td>
  <td>${b.usage.submits}</td><td>${b.usage.inputChars}</td><td>${b.usage.records}</td>
  <td>${b.usage.aiCalls}</td><td>${b.usage.activeDays}</td>
</tr></tbody></table>` : '<div class="empty">暂无使用统计（该账号还没有系统使用记录）</div>'}
`);
}

/** 单个学生页 */
function renderStudentHtml(b, s) {
  const name = s.name;
  const hwRows = [];
  s.subjects.forEach(sb => {
    sb.homework.forEach(h => {
      hwRows.push(`<tr><td>${esc(sb.label)}</td><td>${esc(h.title)}</td><td>${esc(fmtTime(h.date))}</td>
        <td>${esc(ST_LABEL[h.status] || h.status || '—')}</td><td>${h.score == null ? '—' : esc(h.score)}</td></tr>`);
    });
  });

  const subjectBlock = s.subjects.map(sb => {
    const examTxt = sb.exams.length
      ? sb.exams.map(e => `${esc(e.date)} ${esc(e.name)} <b>${esc(e.score == null ? '—' : e.score)}</b>${e.fullScore ? '/' + esc(e.fullScore) : ''}`).join('　')
      : '<span class="muted">—</span>';
    const quizTxt = sb.quizs.length
      ? sb.quizs.map(e => `${esc(e.date)} ${esc(e.name)} <b>${esc(e.score == null ? '—' : e.score)}</b>${e.fullScore ? '/' + esc(e.fullScore) : ''}`).join('　')
      : '<span class="muted">—</span>';
    const kTxt = sb.knowledge.length
      ? sb.knowledge.map(k => `<span class="${lvClass(k.level)}">${esc(k.label)} ${k.level}</span>`).join('　')
      : '<span class="muted">—</span>';
    const pointTxt = sb.points.length
      ? `<table><thead><tr><th style="width:88px">日期</th><th style="width:74px">类型</th><th style="width:56px">分值</th><th>说明</th></tr></thead><tbody>
          ${sb.points.map(p => `<tr><td>${esc(fmtTime(p.date))}</td><td>${esc(TYPE_LABEL[p.type] || p.type)}</td>
            <td style="color:${p.points > 0 ? '#16a34a' : p.points < 0 ? '#dc2626' : '#6b7280'}">${p.points > 0 ? '+' : ''}${esc(p.points)}</td>
            <td>${esc(p.note)}</td></tr>`).join('')}
        </tbody></table>`
      : '<span class="muted">—</span>';
    const stageTxt = sb.stages.length
      ? sb.stages.map(x => `${esc(x.name)}（${esc(x.clearedDate)}）合计 <b>${esc(x.total)}</b>${x.comment ? ` · 评语：${esc(x.comment)}` : ''}`).join('<br>')
      : '';
    const noteTxt = sb.notes.length
      ? `<table><thead><tr><th style="width:90px">日期</th><th>记录</th></tr></thead><tbody>
          ${sb.notes.map(n => `<tr><td>${esc(fmtTime(n.date))}</td><td>${esc(n.content)}</td></tr>`).join('')}</tbody></table>`
      : '';

    return `<h3>${esc(sb.label)}${sb.class ? ` <span class="tag">${esc(sb.class)}</span>` : ''}</h3>
      <div class="kv">
        <div class="k">考试成绩</div><div>${examTxt}</div>
        <div class="k">阶段测试</div><div>${quizTxt}</div>
        <div class="k">知识点掌握</div><div>${kTxt}</div>
        <div class="k">积分合计</div><div><b>${sb.pointsTotal}</b>${stageTxt ? `<br><span class="muted">历史阶段：${stageTxt}</span>` : ''}</div>
      </div>
      <div style="margin-top:6px">${pointTxt}</div>
      ${noteTxt ? `<div style="margin-top:6px"><span class="muted">学科老师记录：</span>${noteTxt}</div>` : ''}`;
  }).join('<div class="sec"></div>');

  const mr = s.mentorRecords;
  const dis = s.discipline;
  const archive = s.archive;
  const archiveHtml = archive ? `<div class="kv">
      ${archive.mentorName ? `<div class="k">负责导师</div><div>${esc(archive.mentorName)}</div>` : ''}
      ${archive.subjectCombo ? `<div class="k">选科组合</div><div>${esc(archive.subjectCombo)}</div>` : ''}
      ${archive.parentContact ? `<div class="k">家长联系</div><div>${esc(archive.parentContact)}</div>` : ''}
      ${archive.archiveStart || archive.archiveEnd ? `<div class="k">建档周期</div><div>${esc(archive.archiveStart || '')} ~ ${esc(archive.archiveEnd || '')}</div>` : ''}
      ${archive.basis ? `<div class="k">基本情况</div><div style="white-space:pre-wrap">${esc(archive.basis)}</div>` : ''}
      ${archive.learning ? `<div class="k">学习情况</div><div style="white-space:pre-wrap">${esc(archive.learning)}</div>` : ''}
      ${archive.status ? `<div class="k">学习状态</div><div style="white-space:pre-wrap">${esc(archive.status)}</div>` : ''}
      ${archive.examPerformance ? `<div class="k">考试情况</div><div style="white-space:pre-wrap">${esc(archive.examPerformance)}</div>` : ''}
      ${archive.mentorSign ? `<div class="k">导师签字</div><div>${esc(archive.mentorSign)}${archive.completeDate ? ` · ${esc(archive.completeDate)}` : ''}</div>` : ''}
    </div>` : '<div class="empty">暂无初始建档</div>';

  const photoHtml = s.photos.length ? s.photos.map(p => {
    const uri = photoDataUri(p);
    return `<span class="photo">${uri ? `<img src="${uri}" alt="">` : `<span class="muted">（图片未内嵌）</span>`}
      <span>${esc(fmtTime(p.time))}${p.note ? ' · ' + esc(p.note) : ''}</span></span>`;
  }).join('') : '<div class="empty">暂无照片</div>';

  return page(`学生_${name}`, `
<h1>${esc(name)} · 学生情况汇总</h1>
<div class="meta">导师：${esc(b.teacher)} ｜ 班级：${esc(s.classes.join(' / ') || '—')} ｜ 导出时间：${esc(fmtTime(Date.now()))}</div>

<div class="cards">
  ${card(s.stats.examCount, '考试场次')}
  ${card(s.stats.hwTotal, '作业次数')}
  ${card(s.stats.hwPoor, '较差')}
  ${card(s.stats.hwMiss, '缺交')}
  ${card(s.stats.pointsTotal, '积分合计')}
  ${card(s.stats.violationCount, '违纪')}
  ${card(s.stats.lateCount, '迟到')}
  ${card(s.stats.recordCount + s.stats.followupCount, '导师记录')}
</div>

<h2>一、初始建档</h2>
${archiveHtml}

<h2>二、各学科学习情况</h2>
${s.subjects.length ? subjectBlock : '<div class="empty">各学科数据中没有该生记录</div>'}

<h2>三、学风记录</h2>
<h3>违纪</h3>
${dis.violations.length ? `<table><thead><tr><th style="width:90px">日期</th><th style="width:70px">时段</th><th>内容</th></tr></thead><tbody>
  ${dis.violations.map(v => `<tr><td>${esc(fmtTime(v.date))}</td><td>${esc(v.period || '')}</td><td>${esc(v.content || '')}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>迟到</h3>
${dis.late.length ? `<table><thead><tr><th style="width:110px">日期</th><th>时段</th></tr></thead><tbody>
  ${dis.late.map(l => `<tr><td>${esc(l.date)}</td><td>${esc(l.periods.join('、'))}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>巡堂记录（提到该生）</h3>
${dis.patrols.length ? `<table><thead><tr><th style="width:90px">日期</th><th style="width:70px">时段</th><th>内容</th></tr></thead><tbody>
  ${dis.patrols.map(p => `<tr><td>${esc(fmtTime(p.date))}</td><td>${esc(p.period || '')}</td><td>${esc(p.content || '')}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}

<h2>四、${esc(b.teacher)} 老师对该生的记录</h2>
<h3>日常观察</h3>
${mr.process.length ? `<table><thead><tr><th style="width:90px">日期</th><th>事件 / 过程</th></tr></thead><tbody>
  ${mr.process.map(r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc([r.event, r.process].filter(Boolean).join(' — '))}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>学生交流</h3>
${mr.communicate.length ? `<table><thead><tr><th style="width:90px">日期</th><th>内容</th></tr></thead><tbody>
  ${mr.communicate.map(r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.content || '')}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>家校沟通</h3>
${mr.family.length ? `<table><thead><tr><th style="width:90px">日期</th><th>内容</th></tr></thead><tbody>
  ${mr.family.map(r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.content || '')}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>学科协同</h3>
${mr.subjectSync.length ? `<table><thead><tr><th style="width:90px">日期</th><th style="width:70px">学科</th><th>内容</th></tr></thead><tbody>
  ${mr.subjectSync.map(r => `<tr><td>${esc(fmtTime(r.time))}</td><td>${esc(r.subject || '')}</td><td>${esc(r.content || '')}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
<h3>跟进事项</h3>
${mr.followups.length ? `<table><thead><tr><th style="width:84px">创建</th><th>事项</th><th>措施/进展</th><th style="width:80px">状态</th></tr></thead><tbody>
  ${mr.followups.map(f => `<tr><td>${esc(fmtTime(f.time))}</td>
    <td><b>${esc(f.title || '')}</b>${f.content ? `<br><span class="muted">${esc(f.content)}</span>` : ''}</td>
    <td>${esc(f.measures || f.progress || '')}${f.expectation ? `<br><span class="muted">期望：${esc(f.expectation)}</span>` : ''}</td>
    <td>${f.status === 'closed' ? '已关闭' + (f.closedResult ? `<br><span class="muted">${esc(f.closedResult)}</span>` : '') : '进行中'}</td></tr>`).join('')}
</tbody></table>` : '<div class="empty">无</div>'}
${mr.weekly.length ? `<h3>周小结（提及该生）</h3>
  ${mr.weekly.map(w => `<div style="margin-bottom:10px"><b>${esc(w.week || '')}</b> <span class="muted">${esc((w.weekStart || '') + ' ~ ' + (w.weekEnd || ''))}</span>
    <div style="white-space:pre-wrap">${esc(w.summary || '')}</div></div>`).join('')}` : ''}

<h2>五、沟通照片</h2>
${photoHtml}

${s.otherMentors.length ? `<h2>六、其他导师与该生的记录</h2>
<table><thead><tr><th>导师</th><th>记录条数</th></tr></thead><tbody>
  ${s.otherMentors.map(o => `<tr><td>${esc(o.teacher)}</td><td>${o.total}</td></tr>`).join('')}
</tbody></table>
<div class="muted" style="font-size:11.5px">仅统计条数，正文见对应导师的导出包。</div>` : ''}
`);
}

/* ---------------- ZIP（store / deflate） ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** 打 ZIP 包：entries = [{ name, data:Buffer }] */
function zipFiles(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  entries.forEach(e => {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const crc = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 6 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);        // version needed
    local.writeUInt16LE(0x0800, 6);    // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);        // time
    local.writeUInt16LE(0x21, 12);     // date（固定值即可）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + payload.length;
  });

  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(parts), cdBuf, end]);
}

/** 打包：导师汇总页 + 每位学生一页 + 说明 */
function buildZip(bundle, onlyNames) {
  const t = bundle.teacher;
  const entries = [];
  entries.push({ name: safeName(`导师数据_${t}`) + '.html', data: Buffer.from(renderTeacherHtml(bundle), 'utf8') });

  const list = arr(onlyNames).length ? bundle.students.filter(s => onlyNames.indexOf(s.name) >= 0) : bundle.students;
  list.forEach(s => {
    entries.push({ name: '学生/' + safeName(s.name) + '.html', data: Buffer.from(renderStudentHtml(bundle, s), 'utf8') });
  });

  const readme = [
    `导师系统数据导出包 — ${t}`,
    `导出时间：${fmtTime(Date.now())}`,
    `导出范围：关注学生 ${list.length} 人（共 ${bundle.students.length} 人）`,
    '',
    '包含内容：',
    `1. 导师数据_${t}.html —— 该导师的导师系统使用数据：履职统计、关注学生一览、`,
    '   日常观察、学生交流、家校沟通、学科协同、跟进事项、周小结、沟通照片清单。',
    '2. 学生/ 文件夹 —— 每位学生一份 HTML，含：',
    '   · 初始建档表（基本信息、学习情况、学习状态、考试情况）',
    '   · 各学科成绩、阶段测试、作业（状态与评分）、积分明细、知识点掌握、学科老师记录',
    '   · 学风记录（违纪、迟到、巡堂）',
    '   · 该导师对该生的全部记录（观察/交流/家校/协同/跟进/周小结）与沟通照片',
    '   · 其他导师与该生的记录条数（正文见各自导出包）',
    '',
    '使用方法：双击 HTML 用浏览器打开；需要 PDF 时按 Ctrl+P 选择「另存为 PDF」。',
    '说明：照片按内嵌方式保存（单张超过 1.5MB 的不内嵌，仅保留文件名）。',
  ].join('\r\n');
  entries.push({ name: '导出说明.txt', data: Buffer.from('\uFEFF' + readme, 'utf8') });
  entries.push({ name: '原始数据.json', data: Buffer.from(JSON.stringify(bundle, null, 2), 'utf8') });

  return zipFiles(entries);
}

module.exports = { init, buildBundle, buildZip, buildSupervision, renderTeacherHtml, renderStudentHtml, zipFiles, crc32 };
