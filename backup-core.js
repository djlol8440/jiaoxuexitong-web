/* =====================================================================
   backup-core.js —— 数据备份与恢复核心模块
   ---------------------------------------------------------------------
   四类备份规则（详见 数据备份与恢复方案.md）：

   ① 系统级自动备份（周备份）  每周日 23:00 触发  全量  保留最近 3 周，更早删除
   ② 系统级月度备份            每月末日 23:30 触发 全量  永久保留，不删除
   ③ 用户手动备份              用户点「备份」触发  仅本人  每账户最多 3 份，超出删最旧
   ④ 个人数据自动备份          登录时(每日一次)触发 仅本人 仅保留最近 3 天

   存储结构（全部位于 备份/ 目录下，分子目录隔离）：
     备份/
       ├─ 系统周备份/    全量_YYYY-Www.json           （例 全量_2026-W40.json）
       ├─ 系统月备份/    全量_YYYY-MM.json            （例 全量_2026-09.json）
       ├─ 手动备份/      <账户>_YYYYMMDD-HHMMSS.json
       ├─ 个人自动备份/  <账户>_YYYYMMDD.json          （同日覆盖）
       └─ 恢复前快照/    快照_<账户>_YYYYMMDD-HHMMSS.json

   设计原则：
     · 所有写盘用「临时文件 + rename」原子落盘，避免半截文件
     · 任何备份/恢复异常都被吞掉，绝不阻塞登录/保存主流程
     · 幂等：同周期内只执行一次（调度器带状态标记）
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

// 四类备份各自的子目录名（相对 BACKUP_DIR）
const DIR_WEEKLY   = '系统周备份';
const DIR_MONTHLY  = '系统月备份';
const DIR_MANUAL   = '手动备份';
const DIR_AUTO     = '个人自动备份';
const DIR_SNAPSHOT = '恢复前快照';

const WEEKLY_KEEP  = 3;   // ① 周备份保留最近 3 周
const MANUAL_KEEP  = 3;   // ③ 手动备份每账户最多 3 份
const AUTO_KEEP_DAYS = 3; // ④ 个人自动备份保留最近 3 天

const p2 = n => String(n).padStart(2, '0');
function safeName(s) { return String(s || 'all').replace(/[\\/:*?"<>|]/g, '_'); }

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}
function dateOnly() {
  const d = new Date();
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
}

// ISO 周年份 + 周号：ISO-8601 星期（周一为一周开始）
function isoWeekKey(d) {
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = dt.getUTCDay() || 7;            // 周日=7
  dt.setUTCDate(dt.getUTCDate() + 4 - day);   // 挪到周四
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  return { year: dt.getUTCFullYear(), week };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// 原子写：先写临时文件，再 rename 覆盖，避免半截 JSON
function atomicWrite(file, content) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

/* =====================================================================
   数据快照采集：由 server.js 注入（避免模块循环依赖）
   回调需返回一个对象 { 完整数据集合 }，键为「数据块名」，值为 JSON 内容。
   ===================================================================== */
let snapshotProvider = null;
function init(provider) { snapshotProvider = provider; }

/**
 * 采集「所有用户数据」的全量快照（系统级备份用）。
 * 返回 { blocks: { 文件名: 序列化后的 JSON 对象 }, files: { 文件名: 原始字节 } }
 */
function collectFullSnapshot() {
  if (!snapshotProvider) throw new Error('backup-core 未初始化 snapshotProvider');
  return snapshotProvider();
}

/* =====================================================================
   ① 系统级周备份 —— 全量，保留最近 3 周
   ===================================================================== */
function weeklyBackup(root, fullBlocks) {
  const dir = path.join(root, DIR_WEEKLY);
  ensureDir(dir);
  const { year, week } = isoWeekKey(new Date());
  const name = `全量_${year}-W${p2(week)}.json`;
  const file = path.join(dir, name);
  atomicWrite(file, JSON.stringify(fullBlocks, null, 2));

  // 清理：只保留最近 WEEKLY_KEEP 个「周」的备份（按文件名里的 年-W周 排序）
  try {
    const entries = fs.readdirSync(dir)
      .filter(f => /^全量_\d{4}-W\d{2}\.json$/.test(f))
      .sort()
      .reverse();
    for (let i = WEEKLY_KEEP; i < entries.length; i++) {
      try { fs.unlinkSync(path.join(dir, entries[i])); } catch (e) {}
    }
  } catch (e) {}
  return name;
}

/* =====================================================================
   ② 系统级月备份 —— 全量，永久保留
   ===================================================================== */
function monthlyBackup(root, fullBlocks) {
  const dir = path.join(root, DIR_MONTHLY);
  ensureDir(dir);
  const d = new Date();
  const name = `全量_${d.getFullYear()}-${p2(d.getMonth() + 1)}.json`;
  const file = path.join(dir, name);
  atomicWrite(file, JSON.stringify(fullBlocks, null, 2));
  return name;
}

/* =====================================================================
   ③ 用户手动备份 —— 仅本人数据，每账户最多 3 份
   ===================================================================== */
function manualBackup(root, account, blocks) {
  const dir = path.join(root, DIR_MANUAL);
  ensureDir(dir);
  const safe = safeName(account);
  let name = `${safe}_${stamp()}.json`;
  // 同一秒内多次备份时追加序号，避免 rename 覆盖同名文件
  if (fs.existsSync(path.join(dir, name))) {
    const base = name.replace(/\.json$/, '');
    let i = 2;
    while (fs.existsSync(path.join(dir, `${base}_${i}.json`))) i++;
    name = `${base}_${i}.json`;
  }
  atomicWrite(path.join(dir, name), JSON.stringify(blocks, null, 2));

  // 清理：该账户只保留最近 MANUAL_KEEP 份
  try {
    const prefix = `${safe}_`;
    const entries = fs.readdirSync(dir)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .sort()
      .reverse();
    for (let i = MANUAL_KEEP; i < entries.length; i++) {
      try { fs.unlinkSync(path.join(dir, entries[i])); } catch (e) {}
    }
  } catch (e) {}
  return name;
}

/* =====================================================================
   ④ 个人数据自动备份 —— 仅本人数据，登录时(每日一次)，保留最近 3 天
   ===================================================================== */
function autoBackup(root, account, blocks) {
  const dir = path.join(root, DIR_AUTO);
  ensureDir(dir);
  const safe = safeName(account);
  const name = `${safe}_${dateOnly()}.json`;
  atomicWrite(path.join(dir, name), JSON.stringify(blocks, null, 2));  // 同日覆盖

  // 清理：该账户只保留最近 AUTO_KEEP_DAYS 个自然日（含今天）
  try {
    const prefix = `${safe}_`;
    const now = new Date();
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (AUTO_KEEP_DAYS - 1));
    const cutoffKey = `${cutoff.getFullYear()}${p2(cutoff.getMonth() + 1)}${p2(cutoff.getDate())}`;
    fs.readdirSync(dir)
      .filter(f => f.startsWith(prefix) && /_\d{8}\.json$/.test(f))
      .forEach(f => {
        const key = f.replace(/\.json$/, '').split('_').pop();
        if (key < cutoffKey) {
          try { fs.unlinkSync(path.join(dir, f)); } catch (e) {}
        }
      });
  } catch (e) {}
  return name;
}

/* =====================================================================
   恢复前快照：任何恢复动作前，把当前数据另存一份，便于回退
   ===================================================================== */
function snapshotBeforeRestore(root, account, blocks) {
  const dir = path.join(root, DIR_SNAPSHOT);
  ensureDir(dir);
  const safe = safeName(account);
  const name = `快照_${safe}_${stamp()}.json`;
  atomicWrite(path.join(dir, name), JSON.stringify(blocks, null, 2));
  return name;
}

/* =====================================================================
   读取某份备份文件（通用），返回解析后的对象或 null
   ===================================================================== */
function readBackup(root, dirName, file) {
  if (!file || !/^[\u4e00-\u9fa5A-Za-z0-9._-]+\.json$/.test(file)) return null;
  const full = path.join(root, dirName, file);
  if (!fs.existsSync(full)) return null;
  try { return JSON.parse(fs.readFileSync(full, 'utf8')); } catch (e) { return null; }
}

function listDir(root, dirName) {
  const dir = path.join(root, dirName);
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => ({ file: f, time: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
      .map(x => x.file);
  } catch (e) { return []; }
}

/* =====================================================================
   调度器：每小时唤醒一次，判断是否到达周备份 / 月备份触发点
   触发点：
     · 周备份：每周日 23:00 之后首次检查（用「上次执行所在周」防重）
     · 月备份：每月最后一天 23:30 之后首次检查（用「上次执行所在月」防重）
   ===================================================================== */
function createScheduler(root, hooks) {
  const state = { lastWeekly: null, lastMonthly: null };  // 存 ISO 键防重
  let timer = null;

  function isLastDayOfMonth(d) {
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const last = new Date(next.getTime() - 86400000);
    return d.getDate() === last.getDate();
  }

  function tick() {
    try {
      const now = new Date();
      const wk = isoWeekKey(now);
      const weekKey = `${wk.year}-W${p2(wk.week)}`;

      // ① 周备份：周日 23:00 后、且本周尚未执行过
      if (now.getDay() === 0 && (now.getHours() * 60 + now.getMinutes()) >= 23 * 60) {
        if (state.lastWeekly !== weekKey) {
          const blocks = collectFullSnapshot();
          const name = weeklyBackup(root, blocks);
          state.lastWeekly = weekKey;
          if (hooks.onBackup) hooks.onBackup('weekly', name);
        }
      }

      // ② 月备份：月末 23:30 后、且本月尚未执行过
      const monthKey = `${now.getFullYear()}-${p2(now.getMonth() + 1)}`;
      if (isLastDayOfMonth(now) && (now.getHours() * 60 + now.getMinutes()) >= 23 * 60 + 30) {
        if (state.lastMonthly !== monthKey) {
          const blocks = collectFullSnapshot();
          const name = monthlyBackup(root, blocks);
          state.lastMonthly = monthKey;
          if (hooks.onBackup) hooks.onBackup('monthly', name);
        }
      }
    } catch (e) {
      if (hooks.onError) hooks.onError(e);
    }
  }

  function start() {
    tick();                       // 启动即检查一次（补当天错过的触发点）
    timer = setInterval(tick, 60 * 60 * 1000);  // 每小时一次
    if (timer.unref) timer.unref();
  }

  function stop() { if (timer) clearInterval(timer); timer = null; }
  function status() { return { lastWeekly: state.lastWeekly, lastMonthly: state.lastMonthly }; }

  return { start, stop, tick, status };
}

module.exports = {
  init,
  // 四类备份
  weeklyBackup, monthlyBackup, manualBackup, autoBackup,
  // 恢复前快照
  snapshotBeforeRestore,
  // 读取 / 列举
  readBackup, listDir,
  // 调度器
  createScheduler,
  // 常量（供 server.js / 前端使用）
  DIR_WEEKLY, DIR_MONTHLY, DIR_MANUAL, DIR_AUTO, DIR_SNAPSHOT,
  WEEKLY_KEEP, MANUAL_KEEP, AUTO_KEEP_DAYS,
  safeName, stamp, dateOnly, isoWeekKey,
};
