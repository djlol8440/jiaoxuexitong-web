'use strict';
/**
 * 积分夺宝（独立模块）
 *
 * 规则：
 *  · 每次夺宝消耗固定积分（后台可调，默认 30 分），消耗写入积分中心手工调整
 *  · 中奖概率按「本期累计抽数」分阶段：如 1~50 抽 1%、51~150 抽 3%、151~400 抽 8%、之后 15%
 *  · 保底为「全班共享」：所有人累计抽满保底次数，下一抽必中（中奖后计数清零）
 *  · 每期只有一份大奖，抽出后自动结算本期：写入历史（含贡献榜）、开启下一期
 *  · 贡献值榜 = 本期大奖抽出前，各学生累计消耗积分排行
 *
 * 数据 data/treasure.json 由本模块自动创建，部署时无需复制任何数据文件。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_STAGES = [
  { to: 50, rate: 1 },
  { to: 150, rate: 3 },
  { to: 400, rate: 8 },
  { to: 0, rate: 15 }     // to = 0 表示「超过上一阶段后的所有次数」
];

const DEFAULTS = {
  enabled: true,
  prizeName: '神秘大奖',
  prizeDesc: '',
  prizeImage: '',
  prizePoints: 0,
  cost: 30,
  stages: DEFAULT_STAGES,
  pity: 300,
  keepEntries: 800
};

let CTX = null;
function init(ctx) { CTX = ctx; }

const str = (v) => String(v == null ? '' : v).trim();
const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const pct = (v) => Math.round(Number(v) * 10000) / 100;   // 0.01 -> 1

function dbFile() { return path.join(CTX.dataDir, 'treasure.json'); }

function blankRound(no) {
  return {
    no: no || 1,
    startedAt: new Date().toISOString(),
    draws: 0,
    spent: 0,
    pity: 0,          // 全班共享保底计数（本期累计抽数，抽满必中）
    entries: [],
    byStudent: {}
  };
}

function load() {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(dbFile(), 'utf8')); } catch (e) { /* 首次运行 */ }
  if (!j || typeof j !== 'object') j = {};
  const out = {
    config: Object.assign({}, DEFAULTS, j.config || {}),
    round: (j.round && typeof j.round === 'object') ? j.round : blankRound(1),
    history: Array.isArray(j.history) ? j.history : []
  };
  const r = out.round;
  const srcRound = (j.round && typeof j.round === 'object') ? j.round : null;
  const hadPity = !!(srcRound && srcRound.pity != null);
  r.no = Math.max(1, Math.round(num(r.no, 1)));
  r.draws = Math.max(0, Math.round(num(r.draws, 0)));
  r.spent = Math.max(0, num(r.spent, 0));
  r.pity = Math.max(0, Math.round(num(r.pity, 0)));
  // 兼容旧数据：早期是「个人保底」，没有 pity 字段时按本期已抽次数接力
  if (!hadPity && r.draws > 0) r.pity = r.draws;
  r.entries = Array.isArray(r.entries) ? r.entries : [];
  r.byStudent = (r.byStudent && typeof r.byStudent === 'object') ? r.byStudent : {};
  if (!r.startedAt) r.startedAt = new Date().toISOString();
  return out;
}

function save(j) {
  const f = dbFile();
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  if (fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.prev'); } catch (e) { /* 备份失败不阻断 */ } }
  fs.renameSync(tmp, f);
}

/* 串行队列：扣分 / 结算等异步步骤之间不允许交叉写，避免丢记录 */
let CHAIN = Promise.resolve();
function queue(fn) {
  const run = () => Promise.resolve().then(fn);
  const p = CHAIN.then(run, run);
  CHAIN = p.catch(() => {});
  return p;
}

/** 归一化阶段：按 to 升序，最后一档 to=0；rate 为百分数 */
function normStages(raw) {
  let arr = Array.isArray(raw) ? raw : [];
  arr = arr.map((s) => ({
    to: Math.max(0, Math.round(num(s && s.to, 0))),
    rate: clamp(0, 100, num(s && s.rate, 0))
  })).filter((s) => s.rate > 0 || s.to > 0);
  if (!arr.length) arr = DEFAULT_STAGES.map((s) => ({ to: s.to, rate: s.rate }));
  const tail = arr.filter((s) => s.to === 0);
  const head = arr.filter((s) => s.to > 0).sort((a, b) => a.to - b.to);
  return head.concat(tail.length ? [tail[tail.length - 1]] : []);
}

function configOf(j) {
  const c = (j && j.config) || {};
  return {
    enabled: c.enabled !== false,
    prizeName: str(c.prizeName) || DEFAULTS.prizeName,
    prizeDesc: str(c.prizeDesc),
    prizeImage: str(c.prizeImage),
    prizePoints: clamp(0, 10000, Math.round(num(c.prizePoints, DEFAULTS.prizePoints))),
    cost: clamp(1, 500, Math.round(num(c.cost, DEFAULTS.cost))),
    stages: normStages(c.stages),
    pity: clamp(0, 100000, Math.round(num(c.pity, DEFAULTS.pity))),
    keepEntries: clamp(100, 5000, Math.round(num(c.keepEntries, DEFAULTS.keepEntries)))
  };
}

/** 第 n 抽（1 开始）的中奖概率，返回 0~1 小数 */
function rateAt(cfg, n) {
  const stages = (cfg.stages && cfg.stages.length) ? cfg.stages : DEFAULT_STAGES;
  const k = Math.max(1, Math.round(num(n, 1)));
  for (const s of stages) {
    if (s.to === 0) return s.rate / 100;
    if (k <= s.to) return s.rate / 100;
  }
  return stages[stages.length - 1].rate / 100;
}

/** 兼容旧调用：按「已抽次数」算下一抽概率 */
function rateOf(cfg, draws) { return rateAt(cfg, (Number(draws) || 0) + 1); }

function boardOf(round, limit) {
  const arr = Object.keys(round.byStudent || {}).map((nm) => {
    const v = round.byStudent[nm] || {};
    return {
      name: nm,
      spent: Math.max(0, num(v.spent, 0)),
      draws: Math.max(0, Math.round(num(v.draws, 0)))
    };
  }).filter((x) => x.spent > 0 || x.draws > 0)
    .sort((a, b) => b.spent - a.spent || b.draws - a.draws);
  arr.forEach((x, i) => { x.rank = i + 1; });
  return limit ? arr.slice(0, limit) : arr;
}

function lastWin(j) {
  const h = j.history && j.history[0];
  if (!h) return null;
  return { roundNo: h.roundNo, prize: h.prize, winner: h.winner, at: h.at, draws: h.draws, spent: h.spent };
}

/** 学生端提示：第几抽起概率会提升（不含首档） */
function boostPoints(cfg) {
  const st = (cfg && cfg.stages) || [];
  const out = [];
  let start = 1;
  for (let i = 0; i < st.length; i++) {
    if (i > 0) out.push(start);
    if (st[i].to === 0) break;
    start = st[i].to + 1;
  }
  return out;
}

/** 期望抽数（按阶段概率数值累加，仅供参考） */
function expectedDraws(cfg) {
  let surv = 1, sum = 0, n = 1;
  while (n < 100000 && surv > 1e-9) {
    sum += surv;
    const p = rateAt(cfg, n);
    if (!(p > 0)) return 0;
    surv *= (1 - p);
    n++;
  }
  return Math.round(sum);
}

/** 学生视角 */
function publicView(name) {
  const j = load();
  const c = configOf(j);
  const r = j.round;
  const nm = str(name);
  const mine = nm ? (r.byStudent[nm] || { draws: 0, spent: 0 }) : { draws: 0, spent: 0 };
  const board = boardOf(r, 20);
  const myRank = nm ? (board.findIndex((x) => x.name === nm) + 1) : 0;

  return {
    enabled: c.enabled,
    config: {
      prizeName: c.prizeName, prizeDesc: c.prizeDesc, prizeImage: c.prizeImage,
      prizePoints: c.prizePoints, cost: c.cost,
      pity: c.pity
    },
    round: {
      no: r.no, startedAt: r.startedAt, draws: r.draws, spent: Math.round(r.spent * 100) / 100,
      // 学生端不暴露概率数值，只告诉「第几抽起概率提升」
      boostAt: boostPoints(c),
      pity: r.pity, pityLeft: c.pity > 0 ? Math.max(0, c.pity - r.pity) : 0
    },
    board,
    me: {
      name: nm, draws: mine.draws || 0, spent: Math.round(num(mine.spent, 0) * 100) / 100, rank: myRank
    },
    lastWin: lastWin(j),
    history: (j.history || []).slice(0, 6).map((h) => ({
      roundNo: h.roundNo, prize: h.prize, winner: h.winner, at: h.at, draws: h.draws, spent: h.spent
    })),
    exchangeMin: CTX && CTX.exchangeMin != null ? CTX.exchangeMin : 100
  };
}

/** 后台视角 */
function teacherView() {
  const j = load();
  const c = configOf(j);
  const r = j.round;
  return {
    config: c,
    round: {
      no: r.no, startedAt: r.startedAt, draws: r.draws, spent: Math.round(r.spent * 100) / 100,
      rate: pct(rateAt(c, r.draws + 1)), nextRate: pct(rateAt(c, r.draws + 2)),
      pity: r.pity, pityLeft: c.pity > 0 ? Math.max(0, c.pity - r.pity) : 0,
      expected: expectedDraws(c)
    },
    board: boardOf(r, 50),
    entries: (r.entries || []).slice(-60).reverse().map((e) => ({
      student: e.student, ts: e.ts, cost: e.cost, rate: e.rate, hit: !!e.hit
    })),
    lastWin: lastWin(j),
    history: (j.history || []).slice(0, 20)
  };
}

/** 解析后台传来的阶段：数组或 "50:1,150:3,0:15" 文本 */
function parseStages(v) {
  if (Array.isArray(v)) return normStages(v);
  const txt = str(v);
  if (!txt) return null;
  const arr = txt.split(/[\n,;，；]+/).map((line) => {
    const m = /^\s*(\d+)\s*[:：]\s*([\d.]+)\s*$/.exec(line);
    if (!m) return null;
    return { to: Number(m[1]), rate: Number(m[2]) };
  }).filter(Boolean);
  return arr.length ? normStages(arr) : null;
}

/** 后台保存设置（只改传入字段） */
function saveConfig(p) {
  return queue(async () => {
    const j = load();
    const cur = configOf(j);
    const next = Object.assign({}, cur);
    ['prizeName', 'prizeDesc', 'prizeImage'].forEach((k) => { if (p && p[k] != null) next[k] = str(p[k]); });
    ['cost', 'prizePoints', 'pity'].forEach((k) => {
      if (p && p[k] != null && p[k] !== '') {
        const v = Number(p[k]);
        if (Number.isFinite(v)) next[k] = v;
      }
    });
    if (p && p.stages != null) {
      const st = parseStages(p.stages);
      if (st && st.length) next.stages = st;
    }
    if (p && p.enabled != null) next.enabled = !!p.enabled;
    j.config = configOf({ config: next });
    save(j);
    return teacherView();
  });
}

/** 作废本期累计并重开一期（贡献榜与共享保底清零，历史保留） */
function resetRound(by) {
  return queue(async () => {
    const j = load();
    const old = j.round;
    const c = configOf(j);
    j.history.unshift({
      roundNo: old.no, prize: c.prizeName, winner: '',
      at: new Date().toISOString(), draws: old.draws, spent: Math.round(old.spent * 100) / 100,
      cost: c.cost, top: boardOf(old, 10), voided: true, by: str(by)
    });
    j.history = j.history.slice(0, 50);
    j.round = blankRound(old.no + 1);
    save(j);
    return teacherView();
  });
}

/**
 * 学生夺宝：扣分 → 记录 → 若中奖则结算本期并开启新一期
 */
function draw(p) {
  const name = str(p && p.name);
  if (!name) return Promise.reject(new Error('请选择学生姓名'));

  return queue(async () => {
    let j = load();
    let c = configOf(j);
    if (!c.enabled) throw new Error('积分夺宝暂未开启');

    const min = (CTX.exchangeMin != null ? CTX.exchangeMin : 100) + c.cost;
    let scores = null;
    try { scores = await CTX.centerScores(); } catch (e) { /* 积分中心不可用则跳过预校验 */ }
    if (scores && scores.has(name)) {
      const bal = Number(scores.get(name)) || 0;
      if (bal < min) {
        throw new Error(`积分需满 ${min} 分才能夺宝（保留 ${min - c.cost} 底分 + ${c.cost} 分消耗），当前 ${bal} 分`);
      }
    }

    const nextNo = j.round.draws + 1;
    const rateBefore = rateAt(c, nextNo);
    const pityBefore = Math.max(0, Math.round(num(j.round.pity, 0)));
    const pityHit = c.pity > 0 && pityBefore + 1 >= c.pity;
    const hit = pityHit || Math.random() < rateBefore;

    // 1) 先扣分（失败则整笔不成立）
    await CTX.centerAdjust(
      name, -c.cost,
      `积分夺宝第 ${j.round.no} 期（消耗 ${c.cost} 分）`,
      'treasure:' + j.round.no, '积分夺宝'
    );

    // 2) 重新读取，避免与其他写入交叉
    j = load();
    c = configOf(j);
    const r = j.round;
    const entry = {
      id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      student: name, ts: Date.now(), cost: c.cost,
      rate: pct(rateBefore), hit: !!hit, pity: !!pityHit, drawNo: r.draws + 1
    };
    r.entries.push(entry);
    if (r.entries.length > c.keepEntries) r.entries = r.entries.slice(-c.keepEntries);
    r.draws = r.draws + 1;
    r.spent = Math.round((num(r.spent, 0) + c.cost) * 100) / 100;
    r.pity = pityHit ? 0 : pityBefore + 1;

    const bs = r.byStudent[name] || { draws: 0, spent: 0 };
    bs.draws = Math.max(0, Math.round(num(bs.draws, 0))) + 1;
    bs.spent = Math.round((num(bs.spent, 0) + c.cost) * 100) / 100;
    r.byStudent[name] = bs;

    const out = {
      win: !!hit, student: name, cost: c.cost,
      prizeName: c.prizeName, prizeImage: c.prizeImage, prizeDesc: c.prizeDesc,
      prizePoints: c.prizePoints,

      roundNo: r.no, pityHit: !!pityHit, drawNo: r.draws,
      reason: pityHit ? 'pity' : 'rate'
    };

    // 3) 中奖：结算本期
    if (hit) {
      const top = boardOf(r, 10);
      j.history.unshift({
        roundNo: r.no, prize: c.prizeName, prizeImage: c.prizeImage,
        winner: name, at: new Date().toISOString(),
        draws: r.draws, spent: Math.round(r.spent * 100) / 100, cost: c.cost, top,
        prizePoints: c.prizePoints, prizePaid: !(c.prizePoints > 0)
      });
      j.history = j.history.slice(0, 50);
      j.round = blankRound(r.no + 1);
      out.roundClosed = true;
      out.top = top;

      if (c.prizePoints > 0) {
        try {
          await CTX.centerAdjust(name, c.prizePoints,
            `积分夺宝中大奖（第 ${out.roundNo} 期 · ${c.prizeName}）`,
            'treasurewin:' + out.roundNo, '积分夺宝');
          j.history[0].prizePaid = true;
        } catch (e) {
          j.history[0].prizePaid = false;
          out.prizePending = true;
        }
      }
    }

    save(j);
    const c2 = configOf(j);
    out.round = {
      no: j.round.no, draws: j.round.draws,
      boostAt: boostPoints(c2),
      pity: j.round.pity,
      pityLeft: c2.pity > 0 ? Math.max(0, c2.pity - j.round.pity) : 0
    };
    out.board = boardOf(j.round, 10);
    return out;
  });
}

/** 补偿：把「中大奖但奖励积分没写成功」的期数补上（幂等） */
async function ensurePrizePaid() {
  let j = load();
  const pending = (j.history || []).filter((h) => h && h.winner && h.prizePoints > 0 && !h.prizePaid);
  for (const h of pending) {
    try {
      await CTX.centerAdjust(h.winner, h.prizePoints,
        `积分夺宝中大奖（第 ${h.roundNo} 期 · ${h.prize}）`,
        'treasurewin:' + h.roundNo, '积分夺宝');
      j = load();
      const t = (j.history || []).find((x) => x.roundNo === h.roundNo && x.winner === h.winner);
      if (t) { t.prizePaid = true; save(j); }
    } catch (e) { /* 下次再试 */ }
  }
}

async function viewWithRepair(name) {
  try { await ensurePrizePaid(); } catch (e) { /* 忽略 */ }
  return publicView(name);
}
async function teacherViewWithRepair() {
  try { await ensurePrizePaid(); } catch (e) { /* 忽略 */ }
  return teacherView();
}

module.exports = {
  init, publicView: viewWithRepair, teacherView: teacherViewWithRepair,
  saveConfig, resetRound, draw, configOf, rateOf, rateAt, parseStages, boostPoints, DEFAULT_STAGES
};
