'use strict';
/**
 * 擂台 · 任务挑战（悬赏挑战）
 *
 * 规则：
 *  · 后台维护「悬赏项目」（标题 / 说明 / 图标 / 启停，可增删改）
 *  · 学生选项目 + 选投入分值（3 或 5 分），提交即扣分 → 状态「待判定」
 *  · 后台逐个判定：通过 → 按倍数发分（默认 2 倍，即投入 3 得 6）；有概率出「金色传说」3 倍 / 5 倍（概率后台可调）
 *  · 判定失败 → 不加分（投入不退）
 *  · 同一学生同一项目在待判定期间不能重复提交
 *
 * 数据 data/quest.json 由模块自动创建。
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  winMult: 2,
  gold3Pct: 5,
  gold5Pct: 1,
  stakes: [3, 5],
  maxPoints: 235,
  allowBelow100: true,
  enabled: true,
  rule: '选一个悬赏任务，投入 3 分或 5 分发起挑战；老师判定通过后按 2 倍返还，' +
    '还有机会触发「金色传说」：3 倍或 5 倍加分。判定失败则本次投入不退、不加分。'
};

let CTX = null;
function init(ctx) { CTX = ctx; }

const str = (v) => String(v == null ? '' : v).trim();
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function dbFile() { return path.join(CTX.dataDir, 'quest.json'); }

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(dbFile(), 'utf8'));
    if (j && typeof j === 'object') {
      return {
        config: Object.assign({}, DEFAULTS, j.config || {}),
        items: Array.isArray(j.items) ? j.items : [],
        records: Array.isArray(j.records) ? j.records : []
      };
    }
  } catch (e) { /* 首次运行 */ }
  return { config: Object.assign({}, DEFAULTS), items: [], records: [] };
}
function save(j) {
  const f = dbFile();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  if (fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.backup.json'); } catch (e) { /* 忽略 */ } }
  fs.renameSync(tmp, f);
}

function configOf(j) {
  const c = (j && j.config) || {};
  const stakes = (Array.isArray(c.stakes) ? c.stakes : DEFAULTS.stakes)
    .map((x) => Math.round(num(x, 0))).filter((x) => x > 0 && x <= 500);
  const g5 = clamp(0, 100, num(c.gold5Pct, DEFAULTS.gold5Pct));
  const g3 = clamp(0, 100 - g5, num(c.gold3Pct, DEFAULTS.gold3Pct));
  return {
    enabled: c.enabled !== false,
    winMult: clamp(1, 20, Math.round(num(c.winMult, DEFAULTS.winMult) * 10) / 10),
    gold3Pct: g3,
    gold5Pct: g5,
    stakes: stakes.length ? Array.from(new Set(stakes)).sort((a, b) => a - b) : DEFAULTS.stakes.slice(),
    maxPoints: clamp(0, 100000, Math.round(num(c.maxPoints, DEFAULTS.maxPoints))),
    allowBelow100: c.allowBelow100 !== false,
    rule: str(c.rule) || DEFAULTS.rule
  };
}

function activeItems(j) { return (j.items || []).filter((x) => x && x.deleted !== true); }

/** 参与门槛：积分不高于上限；低于 100 分是否破格放开 */
function gateOf(c, score) {
  const raw = (score === null || score === undefined || score === '') ? null : Number(score);
  const sc = Number.isFinite(raw) ? raw : null;
  const stakes = c.stakes || [];
  const minStake = stakes.length ? Math.min.apply(null, stakes) : 0;
  const out = {
    maxPoints: c.maxPoints, allowBelow100: c.allowBelow100,
    score: sc, minStake, stakes: [], ok: true, reason: ''
  };
  if (sc == null) { out.stakes = stakes.slice(); return out; }
  out.stakes = stakes.filter((x) => x <= sc);
  if (c.maxPoints > 0 && sc > c.maxPoints) {
    out.ok = false;
    out.reason = '当前 ' + sc + ' 分，超过参与上限 ' + c.maxPoints + ' 分';
  } else if (!c.allowBelow100 && sc < 100) {
    out.ok = false;
    out.reason = '当前 ' + sc + ' 分，低于 100 分暂不能参加';
  } else if (!out.stakes.length) {
    out.ok = false;
    out.reason = '积分不足，参与至少要 ' + minStake + ' 分';
  }
  return out;
}

/** 挑战榜：按「成功次数」排名，其次累计获得积分 */
function boardOf(j) {
  const m = new Map();
  (j.records || []).forEach((r) => {
    if (!r) return;
    const nm = str(r.student);
    if (!nm) return;
    const cur = m.get(nm) || { name: nm, attempts: 0, wins: 0, points: 0, golds: 0 };
    cur.attempts += 1;
    if (r.status === 'win') {
      cur.wins += 1;
      cur.points += Math.max(0, num(r.award, 0));
      if (num(r.mult, 2) >= 3) cur.golds += 1;
    }
    m.set(nm, cur);
  });
  const arr = Array.from(m.values())
    .sort((a, b) => b.wins - a.wins || b.points - a.points || a.name.localeCompare(b.name, 'zh-CN'));
  arr.forEach((x, i) => { x.rank = i + 1; });
  return arr;
}

function pubRecord(r) {
  return {
    id: r.id, itemId: r.itemId, itemTitle: r.itemTitle, icon: r.icon || '🎯',
    stake: num(r.stake, 0), status: r.status,
    mult: num(r.mult, 0), award: num(r.award, 0),
    createdAt: r.createdAt, judgedAt: r.judgedAt || '', note: r.note || ''
  };
}

/** 学生视角 */
function studentView(name, score) {
  const j = load();
  const c = configOf(j);
  const nm = str(name);
  const mine = (j.records || []).filter((r) => str(r.student) === nm)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 10);
  const pendingMap = new Map();
  (j.records || []).forEach((r) => {
    if (r.status === 'pending' && str(r.student) === nm) pendingMap.set(r.itemId, true);
  });
  return {
    enabled: c.enabled,
    rule: c.rule,
    stakes: c.stakes,
    gate: gateOf(c, score),
    winMult: c.winMult,
    gold3Pct: c.gold3Pct,
    gold5Pct: c.gold5Pct,
    items: activeItems(j).filter((x) => x.enabled !== false).map((x) => ({
      id: x.id, title: x.title, note: x.note || '', icon: x.icon || '🎯',
      pending: !!pendingMap.get(x.id)
    })),
    mine: mine.map(pubRecord),
    board: boardOf(j).slice(0, 10),
    myPending: mine.filter((r) => r.status === 'pending').length
  };
}

/** 后台视角：配置 + 全部项目 + 待判定 + 近期记录 */
function teacherView() {
  const j = load();
  return {
    config: configOf(j),
    items: activeItems(j).map((x) => ({
      id: x.id, title: x.title, note: x.note || '', icon: x.icon || '🎯',
      enabled: x.enabled !== false, createdAt: x.createdAt || ''
    })),
    pending: (j.records || []).filter((r) => r.status === 'pending')
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((r) => Object.assign(pubRecord(r), { student: r.student })),
    recent: (j.records || []).filter((r) => r.status !== 'pending')
      .sort((a, b) => ((a.judgedAt || '') < (b.judgedAt || '') ? 1 : -1))
      .slice(0, 30)
      .map((r) => Object.assign(pubRecord(r), { student: r.student, by: r.by || '' })),
    board: boardOf(j).slice(0, 20)
  };
}

/** 后台：保存配置 */
function saveConfig(p) {
  const j = load();
  const c = configOf(j);
  ['winMult', 'gold3Pct', 'gold5Pct', 'maxPoints'].forEach((k) => {
    if (p[k] == null || p[k] === '') return;
    const n = Number(p[k]);
    if (Number.isFinite(n)) c[k] = n;
  });
  if (typeof p.rule === 'string' && str(p.rule)) c.rule = str(p.rule);
  if (p.allowBelow100 != null) c.allowBelow100 = p.allowBelow100 !== false;
  if (p.enabled != null) c.enabled = !!p.enabled;
  if (Array.isArray(p.stakes)) c.stakes = p.stakes;
  j.config = configOf({ config: c });
  save(j);
  return j.config;
}

/** 后台：新增 / 修改悬赏项目 */
function saveItem(p) {
  const title = str(p.title);
  if (!title) throw new Error('请填写悬赏标题');
  if (title.length > 40) throw new Error('标题最多 40 字');
  const j = load();
  const old = p.id ? (j.items || []).find((x) => x.id === p.id && x.deleted !== true) : null;
  if (p.id && !old) throw new Error('悬赏项目不存在');
  const item = {
    id: old ? old.id : uid('qi_'),
    title,
    note: str(p.note).slice(0, 120),
    icon: str(p.icon).slice(0, 4) || '🎯',
    enabled: p.enabled == null ? (old ? old.enabled !== false : true) : !!p.enabled,
    createdAt: old ? old.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    by: str(p.by)
  };
  if (old) j.items = j.items.map((x) => (x.id === item.id ? item : x));
  else j.items.push(item);
  save(j);
  return item;
}

function deleteItem(id) {
  const j = load();
  const it = (j.items || []).find((x) => x.id === id && x.deleted !== true);
  if (!it) throw new Error('悬赏项目不存在');
  const used = (j.records || []).some((r) => r.itemId === id && r.status === 'pending');
  if (used) throw new Error('该项目还有待判定挑战，处理完再删除');
  j.items = j.items.map((x) => (x.id === id ? Object.assign({}, x, { deleted: true, enabled: false, deletedAt: new Date().toISOString() }) : x));
  save(j);
  return { id, deleted: true };
}

/** 学生提交挑战：先扣投入，成功才落记录 */
async function submit(p) {
  const j = load();
  const c = configOf(j);
  if (!c.enabled) throw new Error('任务挑战暂未开放');
  const name = str(p.name);
  const itemId = str(p.itemId);
  const stake = Math.round(num(p.stake, 0));
  if (!name) throw new Error('请选择学生姓名');
  if (!c.stakes.includes(stake)) throw new Error('挑战分值只能选 ' + c.stakes.join(' / ') + ' 分');
  const item = activeItems(j).find((x) => x.id === itemId && x.enabled !== false);
  if (!item) throw new Error('悬赏项目不存在或已停用');
  if ((j.records || []).some((r) => r.status === 'pending' && str(r.student) === name && r.itemId === itemId)) {
    throw new Error('该项目还有一次挑战待判定，等老师判定后再来');
  }

  let scores = null;
  try { scores = await CTX.centerScores(); } catch (e) { /* 不拦 */ }
  const myScore = scores && scores.has(name) ? Number(scores.get(name)) : null;
  const gate = gateOf(c, myScore);
  if (!gate.ok) throw new Error(gate.reason);
  if (myScore != null && myScore < stake) {
    throw new Error('积分不足：本次挑战需要投入 ' + stake + ' 分，当前 ' + myScore + ' 分');
  }

  const rec = {
    id: uid('qc_'),
    student: name, itemId: item.id, itemTitle: item.title, icon: item.icon || '🎯',
    stake, status: 'pending', mult: 0, award: 0,
    createdAt: new Date().toISOString(), judgedAt: '', by: ''
  };
  await CTX.centerAdjust(name, -stake, `任务挑战投入「${item.title}」`, 'quest:' + rec.id, '任务挑战');
  j.records = j.records || [];
  j.records.push(rec);
  save(j);
  return studentView(name);
}

/** 后台逐个判定：通过=按倍数发分（含金传说），失败=不加分 */
async function judge(p) {
  const id = str(p.id);
  if (!id) throw new Error('缺少挑战记录 id');
  const ok = p.ok !== false;
  const j = load();
  const c = configOf(j);
  const rec = (j.records || []).find((r) => r.id === id);
  if (!rec) throw new Error('挑战记录不存在');
  if (rec.status !== 'pending') throw new Error('该挑战已判定过');
  const by = str(p.by) || '后台';

  let mult = 0;
  let award = 0;
  if (ok) {
    const r = Math.random() * 100;
    mult = r < c.gold5Pct ? 5 : (r < c.gold5Pct + c.gold3Pct ? 3 : c.winMult);
    award = Math.round(rec.stake * mult * 10) / 10;
  }

  if (ok && award > 0) {
    try {
      await CTX.centerAdjust(rec.student, award,
        mult >= 3 ? `任务挑战·金色传说 ${mult} 倍「${rec.itemTitle}」` : `任务挑战成功「${rec.itemTitle}」（${mult} 倍）`,
        'questwin:' + rec.id, '任务挑战');
    } catch (e) {
      throw new Error('加分失败：' + e.message + '（可重试，不会重复加）');
    }
  }

  rec.status = ok ? 'win' : 'lose';
  rec.mult = mult;
  rec.award = award;
  rec.judgedAt = new Date().toISOString();
  rec.by = by;
  rec.note = str(p.note).slice(0, 100);
  save(j);
  return { record: pubRecord(rec), student: rec.student, mult, award, gold: mult >= 3, ok };
}

module.exports = {
  init, studentView, teacherView, saveConfig, saveItem, deleteItem, submit, judge,
  configOf, boardOf, gateOf
};
