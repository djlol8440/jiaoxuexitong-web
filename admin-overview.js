/* =====================================================================
   admin-overview.js —— 管理员「学生情况总览」聚合 / 导出 / AI 分析辅助
   依赖注入：init({ SUBJECTS, MENTOR_DATA_FILE, subjectOrderIndex })
   本模块只做「读数据 + 计算」，不处理 HTTP，也不做权限判断。
   ===================================================================== */
const fs = require('fs');

let DEPS = null;
function init(deps) { DEPS = deps; }
function subjects() { return DEPS.SUBJECTS; }
function mentorFile() { return DEPS.MENTOR_DATA_FILE; }
function orderIndex(label) { return DEPS.subjectOrderIndex ? DEPS.subjectOrderIndex(label) : 0; }

const DAY = 24 * 60 * 60 * 1000;
const startOf = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

/* ---------- 时间范围解析：学期 / 月度 / 快捷区间 / 自定义 ---------- */
function resolveRange(range, customFrom, customTo) {
  const now = Date.now();
  const d = new Date(now);
  const y = d.getFullYear(), m = d.getMonth() + 1;
  // 学年分段：9 月~次年 1 月 = 上学期（秋），2 月~7 月 = 下学期（春）
  const termOf = (yy, mm) => (mm >= 9 || mm <= 1)
    ? { name: '上学期', sy: (mm >= 9 ? yy : yy - 1), from: new Date((mm >= 9 ? yy : yy - 1), 8, 1).getTime(), to: new Date((mm >= 9 ? yy + 1 : yy), 0, 31, 23, 59, 59).getTime() }
    : { name: '下学期', sy: yy, from: new Date(yy, 1, 1).getTime(), to: new Date(yy, 6, 31, 23, 59, 59).getTime() };
  let fromTs, toTs, label, name = range || '30d';

  switch (range) {
    case 'semester': {                       // 本学期
      const t = termOf(y, m);
      fromTs = t.from; toTs = Math.min(t.to, now); name = 'semester';
      label = `${t.sy}-${t.sy + 1} 学年${t.name}（${fmtDate(t.from)} ~ ${fmtDate(Math.min(t.to, now))}）`;
      break;
    }
    case 'semester_prev': {                  // 上一学期
      const prevY = (m >= 9 || m <= 1) ? y - 1 : y;
      const prevM = (m >= 9 || m <= 1) ? 2 : 9;   // 当前秋 → 上一个是当年春；当前春 → 上一个是去年秋
      const t = termOf(prevY, prevM);
      fromTs = t.from; toTs = Math.min(t.to, now); name = 'semester_prev';
      label = `上一学期：${t.sy}-${t.sy + 1} 学年${t.name}（${fmtDate(t.from)} ~ ${fmtDate(t.to)}）`;
      break;
    }
    case 'month': {                          // 本月
      fromTs = startOf(new Date(y, m - 1, 1).getTime()); toTs = now; name = 'month';
      label = `本月（${y}-${pad(m)}-01 ~ ${fmtDate(now)}）`;
      break;
    }
    case 'month_prev': {                     // 上月
      const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y;
      fromTs = startOf(new Date(py, pm - 1, 1).getTime());
      toTs = startOf(new Date(y, m - 1, 1).getTime()) - 1; name = 'month_prev';
      label = `上月（${py}-${pad(pm)}）`;
      break;
    }
    case 'term':                             // 别名：等价于本学期
    case 'week': {
      const dow = d.getDay() || 7;
      fromTs = startOf(now - (dow - 1) * DAY); toTs = now; name = 'week';
      label = `本周（${fmtDate(fromTs)} ~ ${fmtDate(now)}）`;
      break;
    }
    case 'today':
      fromTs = startOf(now); toTs = now; name = 'today'; label = `今日（${fmtDate(now)}）`; break;
    case '7d':
      fromTs = startOf(now - 6 * DAY); toTs = now; name = '7d'; label = `近 7 天（${fmtDate(fromTs)} ~ ${fmtDate(now)}）`; break;
    case 'all':
      fromTs = 0; toTs = now; name = 'all'; label = '全部时间'; break;
    default: {
      const f = String(customFrom || '').trim(), t = String(customTo || '').trim();
      const ft = dateTs(f), tt = dateTs(t);
      if (Number.isFinite(ft) && Number.isFinite(tt)) {
        fromTs = Math.min(ft, tt);
        toTs = Math.max(ft, tt) + DAY - 1;      // 含结束当天 23:59:59
        name = 'custom';
        label = `自定义范围（${fmtDate(fromTs)} ~ ${fmtDate(toTs)}）`;
      } else {
        fromTs = startOf(now - 29 * DAY); toTs = now; name = '30d';
        label = `近 30 天（${fmtDate(fromTs)} ~ ${fmtDate(now)}）`;
      }
      break;
    }
  }
  return { name, label, fromTs, toTs, from: fmtDate(fromTs), to: fmtDate(toTs), all: name === 'all' };
}

function pad(n) { return String(n).padStart(2, '0'); }
function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function dateTs(s) {
  if (!s) return NaN;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s).trim());
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const round1 = n => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

/* ---------- 读取导师数据 ---------- */
function readMentor() {
  try {
    if (fs.existsSync(mentorFile())) return JSON.parse(fs.readFileSync(mentorFile(), 'utf8'));
  } catch (e) { /* 忽略 */ }
  return {};
}

/* =====================================================================
   核心：按范围 + 筛选条件聚合全校学生情况
   opts: { range, from, to, subject(all|key), class, q }
   ===================================================================== */
function buildOverview(opts) {
  opts = opts || {};
  const win = resolveRange(opts.range, opts.from, opts.to);
  const onlyKey = (opts.subject && opts.subject !== 'all') ? String(opts.subject) : '';
  const onlyLabel = onlyKey && subjects()[onlyKey] ? subjects()[onlyKey].label : '';
  const classQ = String(opts.class || '').trim();
  const kw = String(opts.q || '').trim();

  const mentor = readMentor();
  const PA = mentor.personalArchive || {};
  const PA_INIT = PA.initial || {}, PA_WEEKLY = PA.weekly || {};
  const disc = mentor.discipline || {};
  const allViolations = Array.isArray(disc.violations) ? disc.violations : [];
  const allPatrols = Array.isArray(disc.patrols) ? disc.patrols : [];
  const lateRoot = disc.late || {};
  const pr = mentor.processRecords || [], cr = mentor.communicateRecords || [], fr = mentor.familyRecords || [];

  const inWin = ts => (!Number.isFinite(ts) ? !!win.all : (ts >= win.fromTs && ts <= win.toTs));

  const map = new Map();
  const getRec = (name, cls) => {
    let r = map.get(name);
    if (!r) {
      r = {
        name, class: cls || '', subjects: [],
        exams: [], hwTotal: 0, hwDone: 0, hwExcellent: 0, hwPoor: 0, hwLate: 0, hwAbsent: 0, hwLeave: 0,
        points: 0, subjectRows: [], behaviorTypes: {},
      };
      map.set(name, r);
    }
    if (cls && !r.class) r.class = cls;
    return r;
  };

  // ---- 各学科数据 ----
  Object.entries(subjects()).forEach(([key, s]) => {
    if (onlyKey && key !== onlyKey) return;
    let d = null;
    try {
      if (!fs.existsSync(s.file)) return;
      d = JSON.parse(fs.readFileSync(s.file, 'utf8'));
    } catch (e) { return; }
    const students = (d && d.students) || [];
    students.forEach(st => {
      if (!st || !st.name) return;
      const sid = st.id;
      const rec = getRec(st.name, st.class || '');
      if (rec.subjects.indexOf(s.label) < 0) rec.subjects.push(s.label);

      // 考试（范围内）
      const exList = (d.exams || []).filter(ex => inWin(dateTs(ex.date))).map(ex => {
        const r = (ex.records || []).find(x => x.studentId === sid);
        if (!r) return null;
        const sc = Number(r.score);
        if (!Number.isFinite(sc) || sc < 0) return null;      // 缺考/负分不统计
        const full = Number(ex.fullScore) > 0 ? Number(ex.fullScore) : 100;
        return { subject: s.label, name: ex.name || '', date: ex.date || '', score: sc, fullScore: full, rate: sc / full * 100 };
      }).filter(Boolean);
      exList.forEach(e => rec.exams.push(e));

      // 阶段测试（同样计入成绩维度）
      const qzList = (d.quizs || []).filter(q => inWin(dateTs(q.date))).map(q => {
        const r = (q.records || []).find(x => x.studentId === sid);
        if (!r) return null;
        const sc = Number(r.score);
        if (!Number.isFinite(sc) || sc < 0) return null;
        const full = Number(q.fullScore) > 0 ? Number(q.fullScore) : 100;
        return { subject: s.label, name: (q.name || '阶段测试'), date: q.date || '', score: sc, fullScore: full, rate: sc / full * 100, quiz: true };
      }).filter(Boolean);
      qzList.forEach(e => rec.exams.push(e));

      // 作业（范围内）
      let hTotal = 0, hDone = 0, hExc = 0, hPoor = 0, hLate = 0, hAbsent = 0, hLeave = 0;
      (d.homeworks || []).forEach(h => {
        if (!inWin(dateTs(h.date))) return;
        const status = (h.records || {})[sid];
        if (status == null) return;
        hTotal++;
        if (status === 'excellent') { hExc++; hDone++; }
        else if (status === 'done') hDone++;
        else if (status === 'poor') hPoor++;
        else if (status === 'late') hLate++;
        else if (status === 'miss' || status === 'absent') hAbsent++;
        else if (status === 'leave') hLeave++;
      });

      // 积分（范围内）
      let pts = 0;
      (d.points || []).forEach(p => {
        if (p.studentId !== sid) return;
        if (!inWin(dateTs(p.date))) return;
        pts += Number(p.points) || 0;
      });

      rec.hwTotal += hTotal; rec.hwDone += hDone; rec.hwExcellent += hExc;
      rec.hwPoor += hPoor; rec.hwLate += hLate; rec.hwAbsent += hAbsent; rec.hwLeave += hLeave;
      rec.points += pts;
      rec.subjectRows.push({
        subject: s.label, exams: exList.length, quizs: qzList.length,
        avgScore: round1(exList.length ? exList.reduce((a, b) => a + b.score, 0) / exList.length : null),
        avgRate: round1(exList.length ? exList.reduce((a, b) => a + b.rate, 0) / exList.length : null),
        hw: hTotal, hwDone: hDone, hwAbsent: hAbsent, hwLate: hLate, points: pts,
      });
    });
  });

  // ---- 行为记录（导师系统 + 学风建设） ----
  const result = [];
  map.forEach(rec => {
    const name = rec.name;
    const myVio = allViolations.filter(v => v && v.student === name && inWin(dateTs(v.date)));
    const lateMap = lateRoot[name] || {};
    const lateDates = new Set(Object.keys(lateMap).filter(dt => inWin(dateTs(dt))));
    myVio.forEach(v => { if (/迟到/.test(String(v.type || v.content || '')) && v.date) lateDates.add(v.date); });
    const vioTypes = {};
    let vioNoLate = 0;
    myVio.forEach(v => {
      const t = (v.type || v.content || '其他违纪').trim();
      if (/迟到/.test(t)) return;            // 迟到单列，不重复计入「违纪」
      vioNoLate++;
      vioTypes[t] = (vioTypes[t] || 0) + 1;
    });
    const patrols = allPatrols.filter(p => p && String(p.content || '').indexOf(name) >= 0 && inWin(dateTs(p.date)));
    const myPr = pr.filter(r => r && r.student === name && inWin(dateTs(r.time)));
    const myCr = cr.filter(r => r && r.student === name && inWin(dateTs(r.time)));
    const myFr = fr.filter(r => r && r.student === name && inWin(dateTs(r.time)));
    const weeklyCount = ((PA_WEEKLY[name]) || []).length;

    rec.behaviorTypes = vioTypes;
    rec.behavior = {
      violationCount: vioNoLate, lateDays: lateDates.size, patrolCount: patrols.length,
      processRecords: myPr.length, communicateRecords: myCr.length, familyRecords: myFr.length,
      hasArchive: !!(PA_INIT[name]), weeklyCount,
      lastMentorDate: [].concat(myPr.map(r => r.time), myCr.map(r => r.time), myFr.map(r => r.time))
        .filter(Boolean).sort().pop() || '',
    };

    // ---- 成绩趋势：按考试日期分组算平均得分率，比较最近两次 ----
    const byDate = {};
    rec.exams.forEach(e => {
      const k = e.date || '无日期';
      (byDate[k] = byDate[k] || []).push(e.rate);
    });
    const dates = Object.keys(byDate).sort();
    const avgOf = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
    const lastRate = dates.length ? avgOf(byDate[dates[dates.length - 1]]) : null;
    const prevRate = dates.length > 1 ? avgOf(byDate[dates[dates.length - 2]]) : null;
    const delta = (lastRate != null && prevRate != null) ? lastRate - prevRate : null;
    const trend = delta == null ? 'unknown' : (delta > 3 ? 'up' : (delta < -3 ? 'down' : 'flat'));
    const avgScore = rec.exams.length ? avgOf(rec.exams.map(e => e.score)) : null;
    const avgRate = rec.exams.length ? avgOf(rec.exams.map(e => e.rate)) : null;
    const doneRate = rec.hwTotal ? rec.hwDone / rec.hwTotal * 100 : null;

    const exams = rec.exams.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    rec.subjects.sort((a, b) => orderIndex(a) - orderIndex(b));
    rec.subjectRows.sort((a, b) => orderIndex(a.subject) - orderIndex(b.subject));

    // 说明：本地预警分在全部学生聚合完成后统一计算（需要有整体基准做相对比较），见下方 result 循环。
    result.push({
      name: rec.name,
      class: rec.class || (PA_INIT[name] && PA_INIT[name].className) || '',
      subjects: rec.subjects,
      examCount: rec.exams.length,
      avgScore: round1(avgScore),
      avgRate: round1(avgRate),
      lastRate: round1(lastRate),
      prevRate: round1(prevRate),
      delta: round1(delta),
      trend,
      homework: {
        total: rec.hwTotal, done: rec.hwDone, excellent: rec.hwExcellent, poor: rec.hwPoor,
        late: rec.hwLate, absent: rec.hwAbsent, leave: rec.hwLeave, doneRate: round1(doneRate),
      },
      className: (PA_INIT[name] && PA_INIT[name].className) || '',
      points: rec.points,
      behaviorTypes: rec.behaviorTypes,
      behavior: rec.behavior,
      riskScore: 0,
      preRisk: '低',
      exams,
      subjectRows: rec.subjectRows,
    });
  });

  // ---- 预警分：以「本次筛选学生的整体水平」为基准做相对比较（绝对阈值会因试卷难度整体失真）----
  const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const baseRate = mean(result.map(s => s.avgRate).filter(v => v != null));
  const baseDone = mean(result.map(s => s.homework.doneRate).filter(v => v != null));
  result.forEach(rec => {
    let risk = 0;
    if (rec.avgRate != null && baseRate != null) risk += clamp((baseRate - rec.avgRate) * 1.5, 0, 40);
    if (rec.homework.doneRate != null && baseDone != null) risk += clamp((baseDone - rec.homework.doneRate) * 1.4, 0, 30);
    risk += clamp(rec.homework.absent * 4, 0, 15);
    risk += clamp(rec.homework.late * 1, 0, 5);
    risk += clamp(rec.behavior.violationCount * 6, 0, 15);
    risk += clamp(rec.behavior.lateDays * 3, 0, 12);
    if (rec.trend === 'down') risk += 10;
    risk = Math.round(clamp(risk, 0, 100));
    rec.riskScore = risk;
    rec.preRisk = risk >= 55 ? '高' : (risk >= 30 ? '中' : '低');
    rec.baseline = { avgRate: round1(baseRate), doneRate: round1(baseDone) };
  });

  // ---- 筛选：班级 / 关键字 ----
  let list = result;
  if (classQ) list = list.filter(s => (s.class || '') === classQ);
  if (kw) list = list.filter(s => s.name.indexOf(kw) >= 0 || (s.class || '').indexOf(kw) >= 0 ||
    (s.subjects || []).some(l => l.indexOf(kw) >= 0));
  list.sort((a, b) => (b.riskScore - a.riskScore) || a.name.localeCompare(b.name, 'zh'));

  // ---- 汇总卡 ----
  const n = list.length || 1;
  const rates = list.map(s => s.avgRate).filter(v => v != null);
  const hwTotalAll = list.reduce((a, s) => a + s.homework.total, 0);
  const hwDoneAll = list.reduce((a, s) => a + s.homework.done, 0);
  const base = {
    students: list.length,
    examRecords: list.reduce((a, s) => a + s.examCount, 0),
    avgRate: round1(rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null),
    homeworkTotal: hwTotalAll,
    homeworkDoneRate: round1(hwTotalAll ? hwDoneAll / hwTotalAll * 100 : null),
    absentCount: list.reduce((a, s) => a + s.homework.absent, 0),
    lateHwCount: list.reduce((a, s) => a + s.homework.late, 0),
    violationCount: list.reduce((a, s) => a + s.behavior.violationCount, 0),
    lateDays: list.reduce((a, s) => a + s.behavior.lateDays, 0),
    patrolCount: list.reduce((a, s) => a + s.behavior.patrolCount, 0),
    downCount: list.filter(s => s.trend === 'down').length,
    highRisk: list.filter(s => s.preRisk === '高').length,
    midRisk: list.filter(s => s.preRisk === '中').length,
    lowRisk: list.filter(s => s.preRisk === '低').length,
    pointsSum: list.reduce((a, s) => a + s.points, 0),
    avgPoints: round1(list.reduce((a, s) => a + s.points, 0) / n),
    baselineAvgRate: round1(mean(list.map(s => s.avgRate).filter(v => v != null))),
    baselineDoneRate: round1(mean(list.map(s => s.homework.doneRate).filter(v => v != null))),
  };

  // 班级选项（供前端下拉；基于当前范围外的全部名册也没关系，取当前聚合结果即可）
  const classes = Array.from(new Set(result.map(s => s.class).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh'));

  const filters = {
    range: win.name, from: opts.from || '', to: opts.to || '',
    subject: onlyKey || 'all', subjectLabel: onlyLabel || '全部学科',
    class: classQ || '', q: kw || '',
  };

  return {
    ok: true, generatedAt: Date.now(), range: win, filters,
    summary: base, classes, students: list,
  };
}

/* ---------- 导出：把当前筛选结果拼成 CSV 行（调用方负责加 BOM / 下载头） ---------- */
function csvEscape(v) {
  const s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCSV(rows) { return rows.map(r => r.map(csvEscape).join(',')).join('\r\n'); }

function exportRows(ov) {
  const f = ov.filters || {};
  const rows = [];
  // 一、筛选条件说明
  rows.push(['学生情况总览 · 导出说明']);
  rows.push(['导出时间', new Date(ov.generatedAt || Date.now()).toLocaleString('zh-CN')]);
  rows.push(['统计范围', ov.range ? ov.range.label : '']);
  rows.push(['学科筛选', f.subjectLabel || '全部学科']);
  rows.push(['班级筛选', f.class || '全部班级']);
  rows.push(['关键字', f.q || '（无）']);
  rows.push([]);
  rows.push(['二、汇总概览']);
  rows.push(['学生数', ov.summary.students]);
  rows.push(['考试/测试记录数', ov.summary.examRecords]);
  rows.push(['平均得分率(%)', ov.summary.avgRate == null ? '—' : ov.summary.avgRate]);
  rows.push(['作业总次数', ov.summary.homeworkTotal]);
  rows.push(['作业完成率(%)', ov.summary.homeworkDoneRate == null ? '—' : ov.summary.homeworkDoneRate]);
  rows.push(['作业缺交次数', ov.summary.absentCount]);
  rows.push(['作业补交次数', ov.summary.lateHwCount]);
  rows.push(['违纪次数', ov.summary.violationCount]);
  rows.push(['迟到天数(人次)', ov.summary.lateDays]);
  rows.push(['成绩下滑人数', ov.summary.downCount]);
  rows.push(['本地预警-高/中/低', `${ov.summary.highRisk} / ${ov.summary.midRisk} / ${ov.summary.lowRisk}`]);
  rows.push(['积分合计', ov.summary.pointsSum]);
  rows.push([]);
  // 三、学生明细
  rows.push(['三、学生明细（按本地预警分降序）']);
  rows.push(['姓名', '班级', '选科', '考试次数', '平均分', '平均得分率(%)', '最近得分率(%)', '上次得分率(%)', '变化(pt)', '趋势',
    '作业次数', '作业完成率(%)', '优秀', '较差', '补交', '缺交', '请假', '积分合计',
    '违纪次数', '迟到天数', '巡堂关注', '过程/交流/家校记录', '导师建档', '本地预警分', '本地预警等级']);
  (ov.students || []).forEach(s => {
    rows.push([
      s.name, s.class || '', (s.subjects || []).join('、'),
      s.examCount, s.avgScore == null ? '—' : s.avgScore, s.avgRate == null ? '—' : s.avgRate,
      s.lastRate == null ? '—' : s.lastRate, s.prevRate == null ? '—' : s.prevRate,
      s.delta == null ? '—' : (s.delta > 0 ? '+' + s.delta : s.delta),
      trendText(s.trend),
      s.homework.total, s.homework.doneRate == null ? '—' : s.homework.doneRate,
      s.homework.excellent, s.homework.poor, s.homework.late, s.homework.absent, s.homework.leave,
      s.points, s.behavior.violationCount, s.behavior.lateDays, s.behavior.patrolCount,
      `${s.behavior.processRecords}/${s.behavior.communicateRecords}/${s.behavior.familyRecords}`,
      s.behavior.hasArchive ? '有' : '无',
      s.riskScore, s.preRisk,
    ]);
  });
  rows.push([]);
  // 四、分学科明细
  rows.push(['四、各学科明细']);
  rows.push(['姓名', '学科', '考试次数', '阶段测试次数', '平均分', '平均得分率(%)', '作业次数', '完成次数', '缺交', '补交', '积分']);
  (ov.students || []).forEach(s => {
    (s.subjectRows || []).forEach(r => {
      rows.push([s.name, r.subject, r.exams, r.quizs, r.avgScore == null ? '—' : r.avgScore,
        r.avgRate == null ? '—' : r.avgRate, r.hw, r.hwDone, r.hwAbsent, r.hwLate, r.points]);
    });
  });
  return { csv: toCSV(rows) };
}

function trendText(t) {
  return t === 'up' ? '上升' : (t === 'down' ? '下降' : (t === 'flat' ? '平稳' : '数据不足'));
}
function riskText(r) {
  const v = String(r || '').toLowerCase();
  if (v.indexOf('high') >= 0 || v.indexOf('高') >= 0) return '高风险';
  if (v.indexOf('mid') >= 0 || v.indexOf('中') >= 0) return '中风险';
  return '低风险';
}

/* =====================================================================
   AI 分析：把学生指标压成紧凑文本 + 解析模型返回的 JSON
   ===================================================================== */
const AI_LIMIT = 60;   // 单次最多送多少名学生（按本地预警分优先）

function buildAnalysisInput(ov) {
  const list = (ov.students || []).slice(0, AI_LIMIT);
  const lines = [];
  lines.push(`统计范围：${ov.range ? ov.range.label : ''}`);
  lines.push(`筛选条件：学科=${(ov.filters && ov.filters.subjectLabel) || '全部'}，班级=${(ov.filters && ov.filters.class) || '全部'}，关键字=${(ov.filters && ov.filters.q) || '无'}`);
  lines.push(`学生总数：${list.length}`);
  lines.push('');
  lines.push('以下每行一名学生（字段：姓名/班级/选科/成绩/作业/积分/行为/导师跟进），请严格依据这些数值判断：');
  list.forEach((s, i) => {
    const examPart = s.examCount
      ? `考试${s.examCount}次 均分${s.avgScore} 平均得分率${s.avgRate}% 最近得分率${s.lastRate}%${s.prevRate != null ? `（上次${s.prevRate}%，变化${s.delta > 0 ? '+' : ''}${s.delta}pt）` : ''} 趋势=${trendText(s.trend)}`
      : '考试数据缺失';
    const hwPart = s.homework.total
      ? `作业${s.homework.total}次 完成率${s.homework.doneRate}%（优秀${s.homework.excellent}/按时${Math.max(0, s.homework.done - s.homework.excellent)}/较差${s.homework.poor}/补交${s.homework.late}/缺交${s.homework.absent}/请假${s.homework.leave}）`
      : '作业数据缺失';
    const beh = s.behavior;
    const behTypes = Object.keys(s.behaviorTypes || {}).length
      ? Object.entries(s.behaviorTypes).map(([k, v]) => `${k}${v}次`).join('、') : '无';
    lines.push(
      `${i + 1}. ${s.name}（班级：${s.class || '—'}｜选科：${(s.subjects || []).join('、') || '—'}）` +
      `｜${examPart}｜${hwPart}｜积分${s.points}｜违纪${beh.violationCount}次（${behTypes}）迟到${beh.lateDays}天 巡堂关注${beh.patrolCount}次` +
      `｜导师建档${beh.hasArchive ? '有' : '无'} 周跟进${beh.weeklyCount}次 过程/交流/家校=${beh.processRecords}/${beh.communicateRecords}/${beh.familyRecords}` +
      `｜本地预警分${s.riskScore}`
    );
  });
  return lines.join('\n');
}

function analysisPrompt(ov) {
  return '你是一名经验丰富的高三年级管理者和数据分析员。下面是某高中高三学生在指定时间段内的学习情况汇总数据。\n' +
    '请基于这些数据进行横向对比与个体诊断，找出真正需要关注的学生。\n\n' +
    '===== 数据开始 =====\n' + buildAnalysisInput(ov) + '\n===== 数据结束 =====\n\n' +
    '【任务要求】\n' +
    '1. 只输出 JSON，不要输出任何解释性文字、标题或代码块标记。\n' +
    '2. JSON 结构固定为：{"items":[{"name":"学生姓名","risk":"high|mid|low","score":0-100的整数,"reasons":["..."],"suggestions":["..."]}]}\n' +
    '3. risk 取值：high=需立即干预，mid=需持续关注，low=状态良好。只挑选出问题学生列入 items（最多 15 名），状态良好的学生不要列入。\n' +
    '4. reasons 必须引用**具体指标数值**做对比，禁止笼统表述。每条写成：「指标+数值+对比/后果」。\n' +
    '   正例："数学A近两次考试得分率由 72% 降至 58%（-14pt），为全班降幅第 2 名"；\n' +
    '   正例："本月作业完成率 63%，低于班级均值 18 个百分点，其中缺交 5 次、补交 3 次"；\n' +
    '   反例："学习状态不佳，需要关注"（缺少数据支撑，禁止）。\n' +
    '   每条 20-60 字，每名学生的 reasons 控制在 2-4 条。\n' +
    '5. suggestions 必须是可落地的干预动作（谁来做、做什么、频次），避免空话。每名学生 2-3 条，每条 15-40 字。\n' +
    '   正例："本周由导师进行一次一对一谈话，重点确认作业缺交原因，并约定每日作业打卡 5 天"。\n' +
    '6. score 为该生风险程度量化分（0-100，越大越危险），需与 reasons 的严重程度匹配。\n' +
    '7. 严禁编造数据中不存在的事实；数据缺失的维度不要推断。\n';
}

/* 解析模型返回：容错处理 ```json 代码块、多余前后缀、数组直出 */
function parseAnalysisResult(content) {
  const raw = String(content || '');
  let txt = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(txt);
  if (fence) txt = fence[1].trim();
  const tryParse = str => {
    try { return JSON.parse(str); } catch (e) { return null; }
  };
  let obj = tryParse(txt);
  if (!obj) {
    const s1 = txt.indexOf('{'), s2 = txt.lastIndexOf('}');
    if (s1 >= 0 && s2 > s1) obj = tryParse(txt.slice(s1, s2 + 1));
  }
  let items = null;
  if (obj && Array.isArray(obj.items)) items = obj.items;
  else if (Array.isArray(obj)) items = obj;
  if (!items) return { ok: false, error: 'AI 返回内容不是合法 JSON', raw };
  items = items.map(it => ({
    name: String(it.name || '').trim(),
    risk: String(it.risk || 'low').trim(),
    score: Number.isFinite(Number(it.score)) ? Number(it.score) : null,
    reasons: Array.isArray(it.reasons) ? it.reasons.map(String) : (it.reasons ? [String(it.reasons)] : []),
    suggestions: Array.isArray(it.suggestions) ? it.suggestions.map(String) : (it.suggestions ? [String(it.suggestions)] : []),
  })).filter(it => it.name);
  return { ok: true, items, raw };
}

module.exports = {
  init, resolveRange, buildOverview, exportRows,
  buildAnalysisInput, analysisPrompt, parseAnalysisResult, trendText, riskText, csvEscape, toCSV,
};
