'use strict';
/**
 * 每日竞猜答题（独立模块 · 一天两题）
 *
 * 规则：
 *  · 每天最多两道图题（第一题 / 第二题），各自独立奖池、独立结算
 *  · 单题奖池 = 初始 6 分 + 该题参与人数 × 3 分 + 上期滚入 + 老师调整
 *  · 学生每天只能选其中一题作答，投入 3 分；答对者平分该题奖池（向下取整，每人最多 6 分）
 *  · 无人答对或有余数，滚入该题下一次（第 1 题滚第 1 题，第 2 题滚第 2 题）
 *  · 老师可随时调整当天任一题的奖池积分（+/-）
 *  · 每天 18:00 揭晓；每名学生每天限参与一次（两题合计一次）
 *  · 结算按「人」记 paid，失败可重试且绝不重复加分
 *
 * 数据 data/quiz.json 由本模块自动创建；旧版单题数据在读取时自动迁移为 questions[]。
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = { cost: 3, poolStart: 6, settleHour: 18, maxShare: 6 };
const CHOICES = ['A', 'B', 'C', 'D'];
const QIDS = ['q1', 'q2'];

let CTX = null;
function init(ctx) { CTX = ctx; }

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const str = (v) => String(v == null ? '' : v).trim();
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
const round0 = (v) => Math.round(num(v, 0));

function dbFile() { return path.join(CTX.dataDir, 'quiz.json'); }

/** 旧数据迁移：单题 day → day.questions[] */
function migrateDay(d) {
  if (!d || Array.isArray(d.questions)) return d;
  const q = {
    key: 'q1', image: d.image || '', answer: str(d.answer).toUpperCase(),
    bets: Array.isArray(d.bets) ? d.bets : [],
    carryIn: round0(d.carryIn), poolAdj: 0,
    settledAt: d.settledAt || '', pool: d.pool, share: d.share, carryOut: d.carryOut
  };
  return { date: d.date, createdAt: d.createdAt, updatedAt: d.updatedAt, by: d.by, questions: [q] };
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(dbFile(), 'utf8'));
    if (j && j.days && typeof j.days === 'object') {
      const cfg = Object.assign({}, j.config || {});
      if (cfg.firstBonus != null || cfg.followBonus != null) {
        delete cfg.firstBonus; delete cfg.followBonus;
        cfg.cost = DEFAULTS.cost; cfg.poolStart = DEFAULTS.poolStart;
      }
      const days = {};
      Object.keys(j.days).forEach((k) => { days[k] = migrateDay(j.days[k]); });
      let carry = j.carry;
      if (typeof carry === 'number') carry = { q1: Math.max(0, round0(carry)), q2: 0 };
      return {
        config: Object.assign({}, DEFAULTS, cfg),
        days,
        carry: { q1: Math.max(0, round0(carry && carry.q1)), q2: Math.max(0, round0(carry && carry.q2)) }
      };
    }
  } catch (e) { /* 首次运行 */ }
  return { config: Object.assign({}, DEFAULTS), days: {}, carry: { q1: 0, q2: 0 } };
}

function save(j) {
  const f = dbFile();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  if (fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.prev'); } catch (e) { /* 备份失败不阻断 */ } }
  fs.renameSync(tmp, f);
}

function configOf(j) {
  const c = (j && j.config) || {};
  return {
    cost: clamp(1, 100, Math.round(num(c.cost, DEFAULTS.cost))),
    poolStart: clamp(0, 10000, Math.round(num(c.poolStart, DEFAULTS.poolStart))),
    settleHour: clamp(0, 23, Math.round(num(c.settleHour, DEFAULTS.settleHour))),
    maxShare: clamp(0, 100, Math.round(num(c.maxShare, DEFAULTS.maxShare)))
  };
}
function revealAt(date, cfg) {
  const [y, m, d] = String(date).split('-').map(Number);
  return new Date(y, m - 1, d, cfg.settleHour, 0, 0).getTime();
}
function today() { return fmt(new Date()); }
function qidOf(v) { const k = str(v).toLowerCase(); return QIDS.indexOf(k) >= 0 ? k : 'q1'; }
function qLabel(qid) { return qid === 'q2' ? '第二题' : '第一题'; }

/** 单题奖池：初始 + 该题参与投入 + 上期滚入 + 老师调整 */
function poolOf(q, c) {
  const n = (q && Array.isArray(q.bets)) ? q.bets.length : 0;
  const raw = c.poolStart + c.cost * n + round0(q && q.carryIn) + round0(q && q.poolAdj);
  return Math.max(0, raw);
}

/** 答题榜单：参与数 / 胜场 / 累计得分，按胜场排名 */
function quizRank(j) {
  const m = new Map();
  Object.keys(j.days || {}).forEach((dt) => {
    const day = j.days[dt] || {};
    (day.questions || []).forEach((q) => {
      const ans = q.settledAt ? str(q.answer).toUpperCase() : '';
      (q.bets || []).forEach((b) => {
        const nm = str(b.student);
        if (!nm || b.charged === false) return;
        const cur = m.get(nm) || { name: nm, count: 0, wins: 0, points: 0 };
        cur.count += 1;
        if (ans && str(b.choice).toUpperCase() === ans) cur.wins += 1;
        cur.points += Math.max(0, round0(b.paid));
        m.set(nm, cur);
      });
    });
  });
  const arr = Array.from(m.values())
    .sort((a, b) => b.wins - a.wins || b.points - a.points || b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  arr.forEach((x, i) => { x.rank = i + 1; });
  return arr;
}

function qPublic(q, c, nm) {
  const ans = q.settledAt ? str(q.answer).toUpperCase() : '';
  const bets = q.bets || [];
  const mine = nm ? bets.find((b) => b.student === nm) : null;
  const out = {
    key: q.key, label: qLabel(q.key), image: q.image || '',
    settled: !!q.settledAt, settledAt: q.settledAt || '',
    pool: q.settledAt ? round0(q.pool) : poolOf(q, c),
    participants: bets.length,
    mine: mine ? { choice: mine.choice, ts: mine.ts, paid: round0(mine.paid) } : null,
    answer: '', share: 0, winners: [], carryOut: 0
  };
  if (q.settledAt) {
    out.answer = ans;
    out.share = round0(q.share);
    out.carryOut = round0(q.carryOut);
    out.winners = bets.filter((b) => str(b.choice).toUpperCase() === ans)
      .sort((a, b) => a.ts - b.ts)
      .map((b) => ({ student: b.student, choice: b.choice, paid: round0(b.paid) }));
  }
  return out;
}

/** 学生视角：两题都返回结构，未揭晓不给答案；另给本人今天是否已参与 */
function publicView(name) {
  const date = today();
  const j = load();
  const c = configOf(j);
  const nm = str(name);
  const day = j.days[date] || null;
  const all = quizRank(j);
  const meRank = all.find((x) => x.name === nm);
  const questions = day ? day.questions.map((q) => qPublic(q, c, nm)) : [];
  const myQ = questions.find((q) => q.mine);
  return {
    date, hasQuiz: questions.length > 0,
    cost: c.cost, poolStart: c.poolStart, settleHour: c.settleHour, maxShare: c.maxShare,
    revealAt: new Date(revealAt(date, c)).toISOString(),
    questions,
    myQid: myQ ? myQ.key : '',
    participants: questions.reduce((a, q) => a + q.participants, 0),
    rank: all.slice(0, 10),
    myCount: meRank ? meRank.count : 0,
    carry: { q1: j.carry.q1, q2: j.carry.q2 }
  };
}

/** 后台视角：两题的答案与全部答题明细 */
function teacherView(date, qid) {
  const d0 = /^\d{4}-\d{2}-\d{2}$/.test(str(date)) ? str(date) : today();
  const j = load();
  const c = configOf(j);
  const day = j.days[d0] || null;
  const out = {
    date: d0, config: c, hasQuiz: !!day, questions: [],
    carry: { q1: j.carry.q1, q2: j.carry.q2 },
    rank: quizRank(j).slice(0, 20),
    activeQid: qidOf(qid)
  };
  if (!day) return out;
  out.questions = day.questions.map((q) => ({
    key: q.key, label: qLabel(q.key), image: q.image || '',
    answer: str(q.answer).toUpperCase(), settled: !!q.settledAt, settledAt: q.settledAt || '',
    pool: q.settledAt ? round0(q.pool) : poolOf(q, c),
    poolAdj: round0(q.poolAdj), carryIn: round0(q.carryIn), carryOut: round0(q.carryOut),
    share: round0(q.share), participants: (q.bets || []).length,
    bets: (q.bets || []).slice().sort((a, b) => a.ts - b.ts)
      .map((b) => ({ student: b.student, choice: b.choice, ts: b.ts, paid: round0(b.paid) }))
  }));
  out.hasQuiz = out.questions.length > 0;
  return out;
}

/** 后台出题 / 改题（同一题有答题后不能换图换答案） */
function saveQuestion(p) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(str(p.date)) ? str(p.date) : today();
  const qid = qidOf(p.qid);
  const answer = str(p.answer).toUpperCase();
  if (CHOICES.indexOf(answer) < 0) throw new Error('请选择正确选项（A/B/C/D）');
  const image = str(p.image);
  if (!image) throw new Error('请上传题目图片');

  const j = load();
  const day = j.days[date] || { date, createdAt: new Date().toISOString(), questions: [] };
  const old = day.questions.find((q) => q.key === qid);
  if (old && old.settledAt) throw new Error('该题已揭晓结算，不能再改题');
  if (old && (old.bets || []).length && (str(old.answer).toUpperCase() !== answer || str(old.image) !== image)) {
    throw new Error('已有学生答题，不能换图或改答案；如需重出请先删除该题');
  }

  j.config = configOf(j);
  ['cost', 'poolStart', 'settleHour', 'maxShare'].forEach((k) => {
    if (p[k] == null || p[k] === '') return;
    const n = Number(p[k]);
    if (Number.isFinite(n)) j.config[k] = n;
  });
  j.config = configOf(j);

  const isNew = !(old && old.createdAt);
  const carryIn = isNew ? Math.max(0, j.carry[qid]) : round0(old.carryIn);
  if (isNew && j.carry[qid] > 0) j.carry[qid] = 0;

  const q = {
    key: qid, image, answer,
    createdAt: (old && old.createdAt) || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    by: str(p.by),
    bets: (old && old.bets) || [],
    carryIn,
    poolAdj: old ? round0(old.poolAdj) : 0,
    settledAt: ''
  };
  if (old) day.questions = day.questions.map((x) => (x.key === qid ? q : x));
  else day.questions.push(q);
  day.questions.sort((a, b) => (a.key < b.key ? -1 : 1));
  day.updatedAt = new Date().toISOString();
  j.days[date] = day;
  save(j);
  return teacherView(date, qid);
}

function deleteQuestion(date, qid) {
  const d0 = /^\d{4}-\d{2}-\d{2}$/.test(str(date)) ? str(date) : today();
  const k = qidOf(qid);
  const j = load();
  const day = j.days[d0];
  if (!day) throw new Error('该日期没有题目');
  const q = day.questions.find((x) => x.key === k);
  if (!q) throw new Error('该题不存在');
  if (q.settledAt) throw new Error('已结算的题目不能删除');
  if ((q.bets || []).length) throw new Error('已有学生答题，不能删除；可先结算或等它自动结算');
  j.carry[k] += Math.max(0, round0(q.carryIn));
  day.questions = day.questions.filter((x) => x.key !== k);
  if (!day.questions.length) delete j.days[d0];
  save(j);
  return { date: d0, qid: k, deleted: true };
}

/** 老师调整当前奖池（可为负，最终不低于 0） */
function adjustPool(p) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(str(p.date)) ? str(p.date) : today();
  const qid = qidOf(p.qid);
  const delta = Math.round(num(p.delta, NaN));
  if (!Number.isFinite(delta) || delta === 0) throw new Error('请填写调整分值（可正可负）');
  const j = load();
  const c = configOf(j);
  const day = j.days[date];
  if (!day) throw new Error('该日期没有题目');
  const q = day.questions.find((x) => x.key === qid);
  if (!q) throw new Error('该题不存在');
  if (q.settledAt) throw new Error('该题已结算，不能再调整奖池');
  const before = poolOf(q, c);
  const after = Math.max(0, before + delta);
  q.poolAdj = round0(q.poolAdj) + (after - before);
  q.poolAdjBy = str(p.by);
  q.poolAdjAt = new Date().toISOString();
  save(j);
  const j2 = load();
  const q2 = j2.days[date].questions.find((x) => x.key === qid);
  return { date, qid, delta: after - before, before, after, pool: poolOf(q2, configOf(j2)) };
}

/** 学生答题：先扣投入积分，成功后才落记录；每人每天只能答一题 */
async function bet(p) {
  const name = str(p && p.name);
  const choice = str(p && p.choice).toUpperCase();
  const qid = qidOf(p && p.qid);
  if (!name) throw new Error('请选择学生姓名');
  if (CHOICES.indexOf(choice) < 0) throw new Error('请选择 A / B / C / D');

  const j = load();
  const c = configOf(j);
  const date = today();
  const day = j.days[date];
  if (!day) throw new Error('今天还没有竞猜题目');
  const q = day.questions.find((x) => x.key === qid);
  if (!q) throw new Error('今天没有' + qLabel(qid));
  if (q.settledAt) throw new Error(qLabel(qid) + '已揭晓，明天再来');
  if (Date.now() >= revealAt(date, c)) throw new Error('已过 ' + c.settleHour + ':00 揭晓时间，明天再来');

  const answered = day.questions.find((x) => (x.bets || []).some((b) => b.student === name));
  if (answered) {
    throw new Error(name + ' 今天已答过' + qLabel(answered.key) + '，每天只能选一题作答');
  }

  let scores = null;
  try { scores = await CTX.centerScores(); } catch (e) { /* 积分中心不可用则不拦余额 */ }
  if (scores && scores.has(name) && Number(scores.get(name)) < c.cost) {
    throw new Error('积分不足：参与竞猜需要投入 ' + c.cost + ' 分，当前 ' + scores.get(name) + ' 分');
  }

  await CTX.centerAdjust(name, -c.cost, `每日竞猜投入（${date} · ${qLabel(qid)}）`, 'quiz:' + date, '每日竞猜');

  q.bets = q.bets || [];
  q.bets.push({
    id: 'q' + Date.now().toString(36),
    student: name, choice, ts: Date.now(), charged: true, paid: 0
  });
  save(j);
  return publicView(name);
}

/** 结算某天某题（qid 为空则结算当天全部题） */
async function settle(date, qid) {
  const d0 = /^\d{4}-\d{2}-\d{2}$/.test(str(date)) ? str(date) : today();
  const j = load();
  const c = configOf(j);
  const day = j.days[d0];
  if (!day) throw new Error('该日期没有竞猜题目');
  const targets = qid ? [qidOf(qid)] : day.questions.map((q) => q.key);
  const out = [];

  for (const key of targets) {
    const q = day.questions.find((x) => x.key === key);
    if (!q) continue;
    if (q.settledAt) { out.push({ qid: key, already: true, settledAt: q.settledAt }); continue; }

    const ans = str(q.answer).toUpperCase();
    const right = (q.bets || []).filter((b) => str(b.choice).toUpperCase() === ans).sort((a, b) => a.ts - b.ts);
    const pool = poolOf(q, c);
    const rawShare = right.length ? Math.floor(pool / right.length) : 0;
    const share = (right.length && c.maxShare > 0) ? Math.min(c.maxShare, rawShare) : rawShare;
    let paidCount = 0;

    if (share > 0) {
      for (const b of right) {
        if (b.paid) continue;
        try {
          await CTX.centerAdjust(b.student, share,
            `每日竞猜答对瓜分（${d0} · ${qLabel(key)}）`, 'quizwin:' + d0, '每日竞猜');
          b.paid = share;
          paidCount++;
          save(j);
        } catch (e) {
          throw new Error(qLabel(key) + '加分失败：' + e.message + '（已发过的人不会重复，可重试）');
        }
      }
    }

    const leftover = Math.max(0, pool - share * right.length);
    q.settledAt = new Date().toISOString();
    q.pool = pool;
    q.share = share;
    q.carryOut = leftover;

    if (leftover > 0) {
      const nextDates = Object.keys(j.days).filter((x) => x > d0).sort();
      let merged = false;
      for (const nd of nextDates) {
        const nq = (j.days[nd].questions || []).find((x) => x.key === key && !x.settledAt);
        if (nq) {
          nq.carryIn = Math.max(0, round0(nq.carryIn)) + leftover;
          q.carryTo = { date: nd };
          merged = true;
          break;
        }
      }
      if (!merged) {
        j.carry[key] = Math.max(0, round0(j.carry[key])) + leftover;
        q.carryTo = { pool: true };
      }
    }
    out.push({
      qid: key, answer: ans, pool, share, paid: paidCount, winners: right.length,
      leftover, carry: j.carry, settledAt: q.settledAt, participants: (q.bets || []).length
    });
  }
  save(j);
  return out.length === 1 ? Object.assign({ date: d0 }, out[0]) : { date: d0, results: out };
}

/** 定时 / 访问时：把已到揭晓时间且未结算的题结算掉（最多补 2 天） */
async function ensureSettle() {
  const j = load();
  const c = configOf(j);
  const now = Date.now();
  const due = Object.keys(j.days)
    .filter((dt) => (j.days[dt].questions || []).some((q) => !q.settledAt && now >= revealAt(dt, c)))
    .sort();
  for (const dt of due.slice(-2)) {
    try { await settle(dt, ''); } catch (e) { /* 下次重试 */ }
  }
}

/** 往期题目（按题拆分），只列有参与的已揭晓题 */
function history(name, limit) {
  const j = load();
  const c = configOf(j);
  const nm = str(name);
  const n = clamp(1, 30, Math.round(num(limit, 10)));
  const items = [];
  Object.keys(j.days || {}).sort().reverse().forEach((dt) => {
    const day = j.days[dt];
    (day.questions || []).forEach((q) => {
      if (!q.settledAt) return;
      const bets = q.bets || [];
      if (!bets.length) return;
      const ans = str(q.answer).toUpperCase();
      const winners = bets.filter((b) => str(b.choice).toUpperCase() === ans);
      const mine = nm ? bets.find((b) => b.student === nm) : null;
      const legacy = q.pool == null;
      const paidSum = winners.reduce((a, b) => a + Math.max(0, round0(b.paid)), 0);
      const maxPaid = winners.reduce((a, b) => Math.max(a, Math.max(0, round0(b.paid))), 0);
      items.push({
        date: dt, qid: q.key, label: qLabel(q.key),
        image: q.image || '', answer: ans,
        participants: bets.length, winners: winners.length,
        legacy,
        pool: legacy ? paidSum : round0(q.pool),
        share: legacy ? maxPaid : round0(q.share),
        carryOut: legacy ? 0 : round0(q.carryOut),
        settledAt: q.settledAt,
        me: mine ? {
          choice: mine.choice, paid: Math.max(0, round0(mine.paid)),
          hit: str(mine.choice).toUpperCase() === ans
        } : null,
        winnerNames: winners.slice(0, 6).map((b) => b.student)
      });
    });
  });
  return { maxShare: c.maxShare, list: items.slice(0, n) };
}

/**
 * 修改某题答案（答题中可直接改；已结算的会撤回旧加分、回退滚入，再按新答案重新结算）
 */
async function changeAnswer(p) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(str(p.date)) ? str(p.date) : today();
  const qid = qidOf(p.qid);
  const answer = str(p.answer).toUpperCase();
  if (CHOICES.indexOf(answer) < 0) throw new Error('答案必须是 A / B / C / D');
  const by = str(p.by) || '后台';

  const j = load();
  const c = configOf(j);
  const day = j.days[date];
  if (!day) throw new Error('该日期没有题目');
  const q = (day.questions || []).find((x) => x.key === qid);
  if (!q) throw new Error('该题不存在');
  const oldAnswer = str(q.answer).toUpperCase();
  if (oldAnswer === answer) throw new Error('答案没有变化（当前就是 ' + answer + '）');

  // 未结算：直接改答案
  if (!q.settledAt) {
    q.answer = answer;
    q.updatedAt = new Date().toISOString();
    q.answerBy = by;
    save(j);
    return {
      date, qid, label: qLabel(qid), answer, oldAnswer, resettled: false,
      message: '答案已改为 ' + answer + '（尚未结算，按新答案正常结算）'
    };
  }

  // 已结算：先撤回旧加分
  const refunded = [];
  const failed = [];
  for (const b of (q.bets || [])) {
    const paid = round0(b.paid);
    if (!(paid > 0)) continue;
    try {
      await CTX.centerAdjust(b.student, -paid,
        '每日竞猜改答案撤回落款（' + date + ' · ' + qLabel(qid) + '）',
        'quizrevoke:' + date + ':' + qid, by);
      refunded.push({ student: b.student, points: paid });
      b.paid = 0;
    } catch (e) {
      failed.push({ student: b.student, error: e.message });
    }
  }
  if (failed.length) {
    save(j);
    throw new Error('撤回旧加分失败：' + failed[0].student + '（' + failed[0].error + '），未改答案，可重试');
  }

  // 回退上次滚入的余数
  const prevCarry = round0(q.carryOut);
  if (prevCarry > 0) {
    if (q.carryTo && q.carryTo.date && j.days[q.carryTo.date]) {
      const nq = (j.days[q.carryTo.date].questions || []).find((x) => x.key === qid);
      if (nq) nq.carryIn = Math.max(0, round0(nq.carryIn) - prevCarry);
    } else {
      j.carry[qid] = Math.max(0, round0(j.carry[qid]) - prevCarry);
    }
  }

  q.answer = answer;
  q.updatedAt = new Date().toISOString();
  q.answerBy = by;
  q.settledAt = '';
  q.share = 0;
  q.carryOut = 0;
  q.carryTo = null;
  save(j);

  const summary = await settle(date, qid);
  return {
    date, qid, label: qLabel(qid), answer, oldAnswer, resettled: true,
    refunded, result: summary,
    message: '答案已改为 ' + answer + '：撤回旧加分 ' + refunded.length + ' 人，重新结算答对 '
      + (summary.winners || 0) + ' 人，每人 ' + (summary.share || 0) + ' 分'
      + ((summary.leftover || 0) ? '，余 ' + summary.leftover + ' 分滚入下期' : '')
  };
}

module.exports = {
  init, publicView, teacherView, saveQuestion, deleteQuestion, bet, settle, ensureSettle, history,
  adjustPool, changeAnswer, configOf, quizRank, poolOf
};
