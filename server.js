/* =====================================================================
   高三物理教学管理系统 — 本地数据服务（零依赖）
   功能：
     1. 提供网页（物理教学管理系统.html）
     2. 数据读写 API：把数据自动保存到本地「教学数据.json」文件
   启动：node server.js   （或双击 启动.bat）
   访问：浏览器打开 http://127.0.0.1:8765
   ===================================================================== */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// 安全与存储增强模块（零第三方依赖，与本文件同目录）
const JX = require('./jxcore.js');
const UC = require('./usagecore.js');   // 账号使用情况统计（登录/在线/输入量/数据量）
// 管理员「学生情况总览」聚合模块（跨学科成绩/作业/行为 + 导出 + AI 分析）
const OV = require('./admin-overview.js');
// 管理员「导师数据导出」模块（导师使用数据 + 名下学生全量数据，按学生分文件打 ZIP）
const MX = require('./mentor-export.js');
// 数据备份与恢复核心模块（四类备份：周/月/手动/个人自动，见 数据备份与恢复方案.md）
const BC = require('./backup-core.js');
// 积分聚合模块（导师系统展示用）：分数取积分中心试算结果，兑换取积分兑换系统。
// 只读两个外部服务，不写它们的数据文件。
const PI = require('./points-integration.js');

const PORT = Number(process.env.TEACHING_PORT || 8765);
const HTTPS_PORT = 8443;   // HTTPS 端口（网页安全访问用）
const HOST = process.env.TEACHING_HOST || '127.0.0.1';   // 监听所有网卡，允许同一 WiFi 下的平板/手机访问
const ROOT = __dirname;
const AUDIT_LOG = path.join(ROOT, 'audit.log');
const HTML_FILE = path.join(ROOT, '教学管理系统.html');
const MENTOR_HTML_FILE = path.join(ROOT, '导师管理系统.html');
const INDEX_HTML_FILE = path.join(ROOT, 'index.html');
const BACKUP_DIR = path.join(ROOT, '备份');
// 导师管理系统独立数据文件（共享部分：导师名单/关注关系/学风建设/学生档案/照片）
const MENTOR_DATA_FILE = path.join(ROOT, '教学数据_导师.json');
// 导师「私有记录」字段：按导师账号拆分，各存一份独立文件 教学数据_导师_<账号>.json
// 动机：防止多人共用一份文件时互相覆盖（历史数据丢失事故的根因）。
const MENTOR_PRIVATE_FIELDS = [
  'processRecords', 'communicateRecords', 'familyRecords',
  'subjectSyncRecords', 'followups', 'weeklySummaries',
];
function mentorPrivateFile(account) {
  if (!account) return null;
  return path.join(ROOT, '教学数据_导师_' + String(account).replace(/[\\/:*?"<>|]/g, '_') + '.json');
}
// 读取某导师的私有记录（无文件则返回空对象）
function readMentorPrivate(account) {
  const f = mentorPrivateFile(account);
  if (!f) return {};
  const cached = JX.readFile(f);
  if (cached !== null) return cached;
  if (fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return {}; } }
  return {};
}
// 某字段是否有实质内容（数组看长度，对象看键数，其余看非空）
function _hasContent(v) {
  if (v === undefined || v === null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return String(v).trim() !== '';
}
/**
 * 写入某导师的私有记录。
 *
 * 空写保护（2026-10-29 样例人员数据丢失事故后加）：
 * 私有文件此前是无条件整体覆盖，一旦客户端在「加载失败」状态下提交了一份
 * 空结构（6 个私有字段全为 []），本人全部历史记录就被瞬间清空，且无留档。
 * 现在若「提交内容 6 个字段全空、而服务端已有记录」，则拒绝覆盖并留档。
 * 这是最终防线：任何前端异常、旧版本页面、误操作都不会再抹掉已有记录。
 * 用户确实想清空全部私有记录时，需走 /api/mentor/private/clear 显式确认。
 *
 * @returns {{written:boolean, kept:boolean, value?:object, backup?:string|null}}
 */
function writeMentorPrivate(account, obj, immediate) {
  const f = mentorPrivateFile(account);
  if (!f) return { written: false, kept: false };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { written: false, kept: false };
  }
  const cur = readMentorPrivate(account);
  const curHas = MENTOR_PRIVATE_FIELDS.some(k => _hasContent(cur[k]));
  const inHas = MENTOR_PRIVATE_FIELDS.some(k => _hasContent(obj[k]));

  if (curHas && !inHas) {
    // 全空覆盖 → 拒绝，并把「险些被抹掉」的服务端版本留档备查
    let kept = null;
    try {
      const d = new Date();
      const p = n => String(n).padStart(2, '0');
      const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      ensureBackupDir();
      kept = `空写拦截_${String(account).replace(/[\\/:*?"<>|]/g, '_')}_${ts}.json`;
      fs.writeFileSync(path.join(BACKUP_DIR, kept), JSON.stringify(cur, null, 2), 'utf8');
    } catch (e) { kept = null; }
    JX.audit(AUDIT_LOG, account, 'PRIVATE_EMPTY_BLOCK',
      `私有记录提交为空，已拒绝覆盖（保留服务端 ${MENTOR_PRIVATE_FIELDS.map(k => k + '=' + (Array.isArray(cur[k]) ? cur[k].length : 0)).join(' ')}，留档 ${kept || '无'}）`);
    return { written: false, kept: true, value: cur, backup: kept };
  }

  // 部分字段：客户端「缺这个字段」（undefined）时保留服务端值；
  // 显式传 [] 视为用户主动清空该类记录，予以尊重。
  const out = Object.assign({}, obj);
  MENTOR_PRIVATE_FIELDS.forEach(k => {
    if (out[k] === undefined && cur[k] !== undefined) out[k] = cur[k];
  });
  JX.writeFile(f, out, !!immediate);
  return { written: true, kept: false, value: out };
}

// =====================================================================
// 导师数据备份/恢复：手动备份长期保留；登录自动备份只保留最近 3 次
// 备份内容 = 共享数据 + 该导师的私有记录（导师视角的完整数据）
// =====================================================================
function mentorFullData(account) {
  const shared = JX.readFile(MENTOR_DATA_FILE) || {};
  const priv = account ? readMentorPrivate(account) : {};
  return Object.assign({}, shared, priv);
}
function mentorBackupStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function mentorBackupFile(account) {
  const safe = String(account || 'all').replace(/[\\/:*?"<>|]/g, '_');
  return `导师备份_${safe}_${mentorBackupStamp()}.json`;
}
function mentorAutoBackupFile(account) {
  const safe = String(account || 'all').replace(/[\\/:*?"<>|]/g, '_');
  return `导师自动备份_${safe}_${mentorBackupStamp()}.json`;
}
function mentorCreateBackup(account, auto) {
  ensureBackupDir();
  const data = mentorFullData(account);
  const name = auto ? mentorAutoBackupFile(account) : mentorBackupFile(account);
  fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify(data, null, 2), 'utf8');
  if (auto) mentorPruneAutoBackups(account);
  return name;
}
// 自动备份只保留最近 3 份（按账号）
function mentorPruneAutoBackups(account) {
  try {
    const safe = String(account || 'all').replace(/[\\/:*?"<>|]/g, '_');
    const prefix = `导师自动备份_${safe}_`;
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .sort()
      .reverse();
    for (let i = 3; i < files.length; i++) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, files[i])); } catch (e) {}
    }
  } catch (e) {}
}
function mentorListBackups(account) {
  try {
    ensureBackupDir();
    const safe = String(account || 'all').replace(/[\\/:*?"<>|]/g, '_');
    return fs.readdirSync(BACKUP_DIR)
      .filter(f => (f.startsWith(`导师备份_${safe}_`) || f.startsWith(`导师自动备份_${safe}_`)) && f.endsWith('.json'))
      .map(f => ({ file: f, auto: f.startsWith('导师自动备份_'), time: f.replace(/^导师(自动)?备份_[^_]+_/, '').replace(/\.json$/, '') }))
      .sort((a, b) => b.time.localeCompare(a.time));
  } catch (e) { return []; }
}
// 沟通照片存储目录（照片单独存文件，JSON 只存文件名）
const PHOTOS_DIR = path.join(ROOT, 'photos');
// 学生头像照片映射（姓名 → 文件名），照片文件仍存 photos/ 目录，复用 /api/photo/<file>
const STU_PHOTO_FILE = path.join(ROOT, '学生照片.json');
function readStuPhotos() {
  try {
    const j = JSON.parse(fs.readFileSync(STU_PHOTO_FILE, 'utf8'));
    if (j && j.photos && typeof j.photos === 'object') return j;
  } catch (e) { /* 首次运行 */ }
  return { photos: {} };
}
function writeStuPhotos(doc) {
  const tmp = STU_PHOTO_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    if (fs.existsSync(STU_PHOTO_FILE)) fs.copyFileSync(STU_PHOTO_FILE, path.join(BACKUP_DIR, '学生照片_' + Date.now() + '.json'));
  } catch (e) { /* 备份失败不阻断 */ }
  fs.renameSync(tmp, STU_PHOTO_FILE);
}
// AI 分析配置（DeepSeek，服务器端保存，不暴露给浏览器）
const AI_CONFIG_FILE = path.join(ROOT, 'ai-config.json');
// AI 助手每日调用计数（按账号，每天重置，服务器端持久化）
const AI_USAGE_FILE = path.join(ROOT, 'ai-usage.json');
const AI_DAILY_LIMIT = 10;   // 每个账号每天最多调用次数

// 学科数据文件映射：不同学科数据单独保存（10 科）
const SUBJECTS = {
  physics:  { label: '物理', file: path.join(ROOT, '教学数据_物理.json') },
  politics: { label: '政治', file: path.join(ROOT, '教学数据_政治.json') },
  chinese:  { label: '语文', file: path.join(ROOT, '教学数据_语文.json') },
  math_a:   { label: '数学A', file: path.join(ROOT, '教学数据_数学A.json') },
  math_b:   { label: '数学B', file: path.join(ROOT, '教学数据_数学B.json') },
  english:  { label: '英语', file: path.join(ROOT, '教学数据_英语.json') },
  japanese: { label: '日语', file: path.join(ROOT, '教学数据_日语.json') },
  chemistry:{ label: '化学', file: path.join(ROOT, '教学数据_化学.json') },
  biology:  { label: '生物', file: path.join(ROOT, '教学数据_生物.json') },
  history:  { label: '历史', file: path.join(ROOT, '教学数据_历史.json') },
  geography:{ label: '地理', file: path.join(ROOT, '教学数据_地理.json') },
};
// 家长端科目显示固定次序（语文/数学/英语/日语/物理/历史/化学/政治/生物/地理）
const SUBJECT_ORDER = ['语文', '数学', '英语', '日语', '物理', '历史', '化学', '政治', '生物', '地理'];
function subjectOrderIndex(label) {
  // 数学A/数学B 均归入「数学」位次
  if (label === '数学A' || label === '数学B') return SUBJECT_ORDER.indexOf('数学');
  const i = SUBJECT_ORDER.indexOf(label);
  return i === -1 ? SUBJECT_ORDER.length : i;
}
OV.init({ SUBJECTS, MENTOR_DATA_FILE, subjectOrderIndex });
MX.init({
  JX, SUBJECTS, subjectOrderIndex, MENTOR_DATA_FILE,
  mentorPrivateFile, readMentorPrivate, PHOTOS_DIR,
  HTML_FILE, UC,
  // 注意：ADMIN_ACCOUNT / DISCIPLINE_ACCOUNT 在此处尚未初始化（const 定义在后面），
  // 这里用同一份字面量，改动账号时两处都要改。
  ADMIN_ACCOUNT: 'admin', DISCIPLINE_ACCOUNT: '学风建设',
});

// 兼容旧数据文件（首次迁移时读取）
const LEGACY_DATA_FILE = path.join(ROOT, '教学数据.json');
// 公共数据文件（值日表/早读表/晚修安排/学生分组等，所有学科共享）
const COMMON_DATA_FILE = path.join(ROOT, '教学数据_公共.json');
// 站内信箱数据文件（教师互发消息 + 系统问题反馈/建议，反馈推送给 admin）
const MESSAGE_DATA_FILE = path.join(ROOT, '教学数据_消息.json');

// 解析学科（默认物理）；未识别学科用物理兜底；自定义教学账号保留其自身 key
function subjectOf(subject) {
  if (SUBJECTS[subject]) return subject;
  if (isCustomAccount(subject)) return subject;   // 自定义账号拥有独立数据空间
  return 'physics';
}
function dataFileOf(subject) {
  if (SUBJECTS[subject]) return SUBJECTS[subject].file;
  if (isCustomAccount(subject)) return path.join(ROOT, '教学数据_自定义_' + subject + '.json');
  return SUBJECTS.physics.file;
}
// 某 subject 的中文显示名（自定义账号返回其绑定学科 label 或账号显示名）
function subjectLabel(subject) {
  if (SUBJECTS[subject]) return SUBJECTS[subject].label;
  const accs = readCustomAccounts();
  const a = accs[subject];
  if (a && a.subject && SUBJECTS[a.subject]) return SUBJECTS[a.subject].label;
  return (a && a.label) || subject || '物理';
}

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

function readData(subject) {
  const file = dataFileOf(subject);
  // 走 jxcore 的一致性视图：优先返回内存中最新数据，避免写入节流窗口内读到旧内容
  const cached = JX.readFile(file);
  if (cached !== null) return cached;
  // 兼容：若学科文件不存在但存在旧的「教学数据.json」，首次迁移到物理
  if (subjectOf(subject) === 'physics' && fs.existsSync(LEGACY_DATA_FILE) && !fs.existsSync(file)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_DATA_FILE, 'utf8'));
      fs.copyFileSync(LEGACY_DATA_FILE, file);
      JX.forgetFile(file);
      JX.writeFile(file, legacy, true);
      return legacy;
    } catch (e) { console.error('[旧数据迁移失败]', e.message); }
  }
  return null;
}

/**
 * 写学科数据。
 * @param {boolean} immediate true=立即落盘（备份恢复、增删学生等重要操作）；false=合并 400ms 内的连续写入
 */
function writeData(subject, obj, immediate) {
  JX.writeFile(dataFileOf(subject), obj, !!immediate);
}

/**
 * 把某个版本落盘留档。
 * 用于「发生并发覆盖」或「基线丢失」时保存被覆盖方的成果，
 * 保证任何人的录入都不会被彻底吞掉，随时可从备份目录找回。
 */
function snapshotCurrent(obj, label) {
  try {
    ensureBackupDir();
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const safe = String(label).replace(/[\\/:*?"<>|]/g, '_');
    const name = `并发留档_${safe}_${ts}.json`;
    fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify(obj, null, 2), 'utf8');
    return name;
  } catch (e) { return null; }
}

/**
 * 带「三向自动合并」的保存。
 *
 * 与早期「版本落后就整体拒绝」不同，这里以用户读到的版本为基线进行三方比对：
 *   · 用户没改而别人改了 → 采用别人的；用户改了别人没改 → 采用用户的；
 *   · 两人改的不是同一处 → 两份改动都保留；
 *   · 只有同一条记录的同一个字段被两人改成不同值时才算冲突，
 *     此时以当前提交者为准（不打断其录入），并把被覆盖的版本自动留档。
 * 因此老师几乎不会遇到「保存被拒、要重录」的情况。
 *
 * @returns { rev, value, conflicts:Array, merged:boolean, degraded:boolean, kept:string|null }
 */
/**
 * 深度保守合并（用于「无法做三向合并」的危险场景）。
 *
 * 背景：早期实现在「客户端没带 rev」时只比较顶层键——一旦客户端携带了
 * personalArchive 这个顶层键，服务端整棵子树就会被客户端版本整体替换，
 * 于是「A 导师刚建好的学生档案，被 B 导师的一次保存抹掉」（建档丢失）。
 * 基线丢失分支更直接：整份 incoming 覆盖服务端。
 *
 * 语义：逐层递归，凡客户端缺失或为空、而服务端有内容的，一律保留服务端；
 * 双方都有的数组做并集（无基线时无法区分「删除」与「未加载」，宁可多留）。
 *
 * @param {*} sv 服务端当前值
 * @param {*} iv 客户端提交值
 */
function deepConservativeMerge(sv, iv) {
  const isPlainObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const isEmptyVal = v => v === undefined || v === null ||
    (Array.isArray(v) && v.length === 0) ||
    (isPlainObj(v) && Object.keys(v).length === 0);

  // 客户端没带 / 为空，服务端有内容 → 保留服务端
  if (iv === undefined || (isEmptyVal(iv) && !isEmptyVal(sv))) return sv;
  // 服务端缺失或为空 → 采用客户端
  if (sv === undefined || isEmptyVal(sv)) return iv;

  // 双方都是数组：按 id 对齐合并，否则按内容做并集（避免丢任一方的记录）
  if (Array.isArray(sv) && Array.isArray(iv)) {
    const hasId = v => v && typeof v === 'object' && !Array.isArray(v) && v.id !== undefined;
    if (sv.length > 0 && iv.length > 0 && sv.every(hasId) && iv.every(hasId)) {
      const map = new Map();
      sv.forEach(v => map.set(String(v.id), v));
      iv.forEach(v => {
        const k = String(v.id);
        map.set(k, map.has(k) ? deepConservativeMerge(map.get(k), v) : v);
      });
      return Array.from(map.values());
    }
    const seen = new Set(iv.map(v => { try { return JSON.stringify(v); } catch (e) { return String(v); } }));
    const out = iv.slice();
    sv.forEach(v => {
      let k; try { k = JSON.stringify(v); } catch (e) { k = String(v); }
      if (!seen.has(k)) { seen.add(k); out.push(v); }
    });
    return out;
  }

  // 双方都是普通对象：逐键递归 —— 修复建档丢失的关键
  if (isPlainObj(sv) && isPlainObj(iv)) {
    const out = {};
    for (const k of new Set([].concat(Object.keys(sv), Object.keys(iv)))) {
      out[k] = deepConservativeMerge(sv[k], iv[k]);
    }
    return out;
  }

  // 标量或类型不同 → 以提交方为准
  return iv;
}

function saveMerged(file, incoming, clientRev, sess, label, immediate) {
  const cur = JX.readFile(file);
  const curRev = cur === null ? '' : JX.revOf(cur);

  // 版本一致：直接写入，零开销（正常场景）
  if (clientRev === curRev) {
    JX.writeFile(file, incoming, !!immediate);
    return { rev: JX.revOf(incoming), value: incoming, conflicts: [], merged: false, degraded: false, kept: null };
  }

  // 客户端没带版本号（页面刷新后 rev 内存丢失）：不能盲目直接覆盖，
  // 否则会把「客户端本地不完整的数据」整体盖到服务端，造成大量数据丢失。
  // 改为「保守合并」：以服务端当前为基线，客户端缺失/为空的键保留服务端值。
  if (!clientRev) {
    let mergedVal = incoming;
    let kept = null;
    if (cur !== null && incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
      // 逐层递归保守合并：客户端缺失/为空的部分保留服务端，
      // 避免 personalArchive.initial 这类嵌套结构被整体替换（建档丢失）
      mergedVal = deepConservativeMerge(cur, incoming);
      kept = snapshotCurrent(cur, label + '_无版本保护');
      JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'MERGE_NOREV',
        `${label}：客户端未带版本，已做深度保守合并（服务端版本留档 ${kept || '无'}）`);
    }
    JX.writeFile(file, mergedVal, !!immediate);
    return { rev: JX.revOf(mergedVal), value: mergedVal, conflicts: [], merged: true, degraded: false, kept };
  }

  const base = JX.versionByRev(file, clientRev);
  if (base === null) {
    // 基线丢失（服务重启过，或版本过久已被挤出缓存）。
    // 早期这里直接「以提交者为准」整份覆盖 incoming —— 若提交方拿到的是旧副本，
    // 服务端上别人的成果（含已建好的学生档案）会被整片抹掉。
    // 改为：先留档服务端当前版本，再做深度保守合并，保证双方内容都不丢。
    const kept = cur === null ? null : snapshotCurrent(cur, label + '_基线丢失');
    const mergedVal = (cur !== null && incoming && typeof incoming === 'object' && !Array.isArray(incoming))
      ? deepConservativeMerge(cur, incoming)
      : incoming;
    JX.writeFile(file, mergedVal, !!immediate);
    JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'MERGE_DEGRADE',
      `${label}：基线丢失，已做深度保守合并（服务端版本留档 ${kept || '无'}）`);
    return { rev: JX.revOf(mergedVal), value: mergedVal, conflicts: [], merged: true, degraded: true, kept };
  }

  const r = JX.merge3(base, incoming, cur);
  let kept = null;
  if (r.conflicts && r.conflicts.length) {
    // 有真正冲突：把被覆盖方的版本存下来，事后可随时找回
    kept = snapshotCurrent(cur, label + '_冲突');
    JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'MERGE_CONFLICT',
      `${label}：自动合并，${r.conflicts.length} 处冲突（对方版本留档 ${kept || '无'}）`);
  } else {
    JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'MERGE_OK', `${label}：已自动与他人改动合并`);
  }
  JX.writeFile(file, r.value, !!immediate);
  return { rev: JX.revOf(r.value), value: r.value, conflicts: r.conflicts, merged: true, degraded: false, kept };
}

/** 合并结果 -> 返回给前端的提示信息 */
function mergeNotice(sv) {
  const paths = (sv.conflicts || []).slice(0, 10).map(c => c.path);
  const n = {
    merged: sv.merged,
    conflictCount: (sv.conflicts || []).length,
    conflictPaths: paths,
    // 冲突时对被覆盖方留的档名，便于事后找回
    keptSnapshot: sv.kept || ''
  };
  // 发生了合并时回传合并后的完整数据，让客户端就地跟上最新版，
  // 否则它下次保存会带着自己的旧副本把别人的成果覆盖回去。
  if (sv.merged || sv.degraded) n.data = sv.value;
  return n;
}

// ---- 使用情况埋点 ----
/** 读取写入前的「快照」：当前数据内容 + 文件大小，供写后折算用量 */
function usageBefore(file, CurReader) {
  try {
    let cur = null;
    try { cur = typeof CurReader === 'function' ? CurReader() : null; } catch (e) { cur = null; }
    return { data: cur, size: UC.fileBytes(file) };
  } catch (e) { return { data: null, size: 0 }; }
}
/**
 * 把一次成功写库折算成统计指标并计入该账号。
 *   输入字数 / 记录数 —— 由写前快照与写后结果做递归比对得到；
 *   存储净增       —— 写后文件大小 - 写前文件大小（删数据时可能为负）。
 */
function usageAfter(sess, file, before, after, label) {
  try {
    if (!sess) return;
    const afterBytes = UC.fileBytes(file);
    const dv = UC.diffWrite(before && before.data !== undefined ? before.data : null, after);
    UC.recordWrite(sess.account, sess.role, {
      label: label || '数据保存',
      chars: dv.chars,
      records: dv.records,
      bytes: before && before.size ? (afterBytes - before.size) : 0
    });
  } catch (e) { /* 统计异常绝不影响主流程 */ }
}

// ---- 公共数据（跨学科共享） ----
function readCommon() {
  const cached = JX.readFile(COMMON_DATA_FILE);
  if (cached !== null) return cached;
  return null;
}
function writeCommon(obj, immediate) {
  JX.writeFile(COMMON_DATA_FILE, obj, !!immediate);
}

// ---- 站内信箱（消息 + 反馈） ----

/** 读取全部消息，无文件时返回空结构 */
function readMessages() {
  const obj = JX.readFile(MESSAGE_DATA_FILE);
  if (obj && Array.isArray(obj.messages)) return obj;
  return { messages: [] };
}
function writeMessages(obj, immediate) {
  JX.writeFile(MESSAGE_DATA_FILE, obj, !!immediate);
}

/** 账号 -> 中文显示名（用于消息的收发件人） */
function accountLabel(id) {
  if (!id) return '';
  if (id === '@all') return '所有教师';
  if (id === ADMIN_ACCOUNT) return '管理员';
  if (id === FAMILY_ACCOUNT) return '家长';
  if (SUBJECTS[id]) return SUBJECTS[id].label + '教师';
  return String(id);   // 导师姓名、学风建设等直接显示
}

// ---- 学生负面事件自动推送导师信箱 ----

/** 作业状态是否为「需要提醒导师」的负面状态
 *  只有「较差 poor」「未交 miss」会推送到导师信箱；
 *  「补交 late」「请假 leave」属于已补做/有正当理由，不再提醒。 */
function isNegativeStatus(s) {
  return s === 'poor' || s === 'miss';
}

/** 关注某学生（按姓名）的所有导师账号（去重） */
function mentorsOfStudentName(name) {
  const mentors = [];
  try {
    if (!name) return mentors;
    const md = JX.readFile(MENTOR_DATA_FILE);
    if (!md || !md.focusedStudents || typeof md.focusedStudents !== 'object') return mentors;
    const seen = new Set();
    Object.keys(md.focusedStudents).forEach(acc => {
      const list = md.focusedStudents[acc];
      if (Array.isArray(list) && list.indexOf(name) !== -1 && !seen.has(acc)) {
        seen.add(acc);
        mentors.push(acc);
      }
    });
  } catch (e) { /* 读取异常时视为无导师，绝不影响保存流程 */ }
  return mentors;
}

/** 按学生 id 查姓名 */
function studentNameById(subjectKey, id) {
  try {
    if (!id) return null;
    const data = JX.readFile(dataFileOf(subjectKey));
    if (!data || !Array.isArray(data.students)) return null;
    const st = data.students.find(s => s && s.id === id);
    return st ? st.name : null;
  } catch (e) { return null; }
}

/** 追加一条系统提醒消息到站内信箱（to 为空则直接返回）。ref 可选，用于把提醒关联到具体记录（如违纪 id）以便查询已读状态 */
/* =====================================================================
   导师「学生建档」—— 字段完整性 + 保存原子性
   ===================================================================== */

/** 初始建档表的完整字段清单（缺失的一律补空串，保证再次读取时字段齐全） */
const ARCHIVE_FIELDS = [
  'studentName', 'mentorName', 'archiveStart', 'archiveEnd',
  'subjectCombo', 'parentContact',
  'basis', 'learning', 'status', 'examPerformance',
  'mentorSign', 'completeDate',
];

/**
 * 规范化 personalArchive.initial：
 *  · 补齐模板字段（基本信息 / 导师分配 / 联系方式等），避免「保存了但字段残缺」；
 *  · 丢弃拿不到学生姓名的残缺记录，防止留下无法关联到学生的孤儿键；
 *  · 模板之外的自定义字段原样保留，绝不丢数据。
 * @returns {{normalized:Object, filled:number, dropped:number}}
 */
function normalizeArchiveInitial(initial) {
  if (!initial || typeof initial !== 'object' || Array.isArray(initial)) {
    return { normalized: {}, filled: 0, dropped: 0 };
  }
  const out = {};
  let filled = 0, dropped = 0;
  Object.keys(initial).forEach(key => {
    const rec = initial[key];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) { dropped++; return; }
    const name = String(key || '').trim() || String(rec.studentName || '').trim();
    if (!name) { dropped++; return; }
    const o = Object.assign({}, rec);
    ARCHIVE_FIELDS.forEach(f => {
      if (o[f] === undefined || o[f] === null) { o[f] = ''; filled++; }
    });
    if (!String(o.studentName || '').trim()) o.studentName = name;
    out[name] = o;
  });
  return { normalized: out, filled, dropped };
}

/** 回滚导师共享数据到某个快照（保存失败时调用，保证不留半成品） */
function rollbackMentorShared(snapshot, account, reason) {
  try {
    if (snapshot) {
      JX.forgetFile(MENTOR_DATA_FILE);
      JX.writeFile(MENTOR_DATA_FILE, snapshot, true);
    }
    JX.audit(AUDIT_LOG, account || '-', 'SAVE_ROLLBACK', reason);
  } catch (e) { /* 回滚失败也要让上层抛出原始错误 */ }
}

/**
 * 保存后回读校验：确认建档记录没有「被合并过程误删」。
 *
 * 关键区分：
 *  · 客户端主动删除（rev 一致的直接写入路径）→ 属于正常业务，绝不能补回；
 *  · 合并/降级路径下客户端本就持有、落盘后却不见了的记录 → 才算异常丢失，需要补回。
 * 因此只在 merged=true 时校验，且只补回「客户端 incoming 里本来就有」的那些名字。
 *
 * @param {object} before   保存前的共享数据
 * @param {object} incoming 本次提交的共享数据（代表客户端意图）
 * @param {boolean} merged  本次是否走了合并/降级路径
 * @returns {{before:number, after:number, lost:string[], recovered:number}|null}
 */
function verifyArchivePersisted(before, incoming, merged, account) {
  try {
    if (!merged) return null;   // 直接写入：以客户端提交的为准，不做补回（否则删除永远删不掉）
    const after = JX.readFile(MENTOR_DATA_FILE);
    const beforeInit = (before && before.personalArchive && before.personalArchive.initial) || {};
    const afterInit = (after && after.personalArchive && after.personalArchive.initial) || {};
    const clientInit = (incoming && incoming.personalArchive && incoming.personalArchive.initial) || {};
    // 只有「保存前有 + 客户端提交了 + 落盘后没了」才算异常丢失
    const lost = Object.keys(beforeInit).filter(n => !(n in afterInit) && (n in clientInit));
    const info = { before: Object.keys(beforeInit).length, after: Object.keys(afterInit).length, lost, recovered: 0 };
    if (lost.length) {
      const fixed = JSON.parse(JSON.stringify(after || {}));
      fixed.personalArchive = fixed.personalArchive || {};
      fixed.personalArchive.initial = Object.assign({}, beforeInit, afterInit);
      JX.writeFile(MENTOR_DATA_FILE, fixed, true);
      info.recovered = lost.length;
      info.after = Object.keys(fixed.personalArchive.initial).length;
      JX.audit(AUDIT_LOG, account || '-', 'ARCHIVE_RECOVER',
        `回读校验发现建档丢失 ${lost.length} 条，已自动补回：${lost.join('、')}`);
    }
    return info;
  } catch (e) { return null; }
}

/**
 * 推送一条系统提醒到指定收件人信箱。
 *
 * @param {string} to     收件人账号
 * @param {string} text   正文
 * @param {string} ref    幂等引用键（同一条负面记录重复保存时不会重复推送）
 * @param {object|null} source 负面记录的来源信息，随消息一同存储，用于列表/详情/通知统一展示：
 *   { student, subject, subjectLabel, sourceTime, sourceType, detail }
 *   · subject      学科英文 key（如 physics）；非学科来源传 '' 或 '学风建设'
 *   · sourceTime   记录产生的时间（作业日期 / 违纪日期+时段 / 迟到日期+时段）
 *   · sourceType   'homework' | 'violation' | 'late' | 'patrol'
 */
function pushSystemMessage(to, text, ref, source) {
  if (!to) return 0;
  try {
    const data = readMessages();
    // 幂等：同一条负面记录（ref 相同）对同一收件人只推一次。
    // 之前 ref 只存不用，合并/重复保存会让同一条违纪/作业提醒在信箱里重复出现。
    if (ref && Array.isArray(data.messages) &&
        data.messages.some(m => m && m.ref === ref && m.to === to)) {
      return 0;
    }
    data.messages.push({
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      kind: 'notice',
      from: 'system',
      fromLabel: '系统提醒',
      to,
      toLabel: accountLabel(to),
      text,
      ts: Date.now(),
      readBy: [],
      ref: ref || '',
      // 来源标注：与负面记录一并持久化，并关联到对应学生
      source: source ? {
        student: String(source.student || ''),
        subject: String(source.subject || ''),
        subjectLabel: String(source.subjectLabel || ''),
        sourceTime: String(source.sourceTime || ''),
        sourceType: String(source.sourceType || ''),
        detail: String(source.detail || '')
      } : null
    });
    writeMessages(data);
    return 1;
  } catch (e) { /* 推送失败不影响保存流程 */ return 0; }
}

/** 规范化随消息存储的来源信息（与 pushSystemMessage 内部一致） */
function normalizeSource(source) {
  if (!source) return null;
  return {
    student: String(source.student || ''),
    subject: String(source.subject || ''),
    subjectLabel: String(source.subjectLabel || ''),
    sourceTime: String(source.sourceTime || ''),
    sourceType: String(source.sourceType || ''),
    detail: String(source.detail || '')
  };
}

/**
 * 撤回已推送的系统提醒（按 ref + 收件人删除）。
 *
 * 场景：老师先把学生标为「较差/未交」，发现标错后又改回「优秀/完成」或直接清除标记，
 * 之前推给导师的那条提醒就与现状不符，应当一并撤回，避免导师按错误信息去谈话。
 *
 * @param {string} ref 幂等引用键（如 'h:physics|作业id|学生id'）
 * @param {string[]|string} toList 只撤回这些收件人的消息；不传则不限收件人
 * @returns {number} 实际撤回条数
 */
function retractSystemMessage(ref, toList) {
  if (!ref) return 0;
  try {
    const data = readMessages();
    if (!Array.isArray(data.messages) || !data.messages.length) return 0;
    const tos = Array.isArray(toList) ? toList : (toList ? [toList] : null);
    const before = data.messages.length;
    data.messages = data.messages.filter(m => {
      if (!m || m.from !== 'system' || m.ref !== ref) return true;   // 非本条提醒：保留
      if (tos && tos.length && tos.indexOf(m.to) < 0) return true;   // 不在撤回范围：保留
      return false;                                                  // 命中：删除
    });
    const removed = before - data.messages.length;
    if (removed > 0) writeMessages(data, true);
    return removed;
  } catch (e) { return 0; }
}

/**
 * 就地更新已推送提醒的正文与来源（ref 相同、收件人相同）。
 * 例如状态由「较差」改为「未交」：同一件事不该给导师留两条或留旧文案，
 * 这里保留原 id / ts / readBy（不重新标未读），只把文字改成最新状态。
 * @returns {number} 更新的消息条数；0 表示没有可更新的（调用方可回退到 push）
 */
function refreshSystemMessage(ref, toList, text, source) {
  if (!ref || !text) return 0;
  try {
    const data = readMessages();
    if (!Array.isArray(data.messages) || !data.messages.length) return 0;
    const tos = Array.isArray(toList) ? toList : (toList ? [toList] : null);
    let changed = 0;
    data.messages.forEach(m => {
      if (!m || m.from !== 'system' || m.ref !== ref) return;
      if (tos && tos.length && tos.indexOf(m.to) < 0) return;
      m.text = text;
      m.source = normalizeSource(source);
      m.editedAt = Date.now();
      changed++;
    });
    if (changed > 0) writeMessages(data, true);
    return changed;
  } catch (e) { return 0; }
}

/**
 * 统一来源标注文案 —— 服务端生成，保证列表/详情/通知所有入口格式一致。
 * 历史消息没有 source 字段时返回 null，由前端做兼容兜底。
 * @param {object} m 消息对象
 * @returns {string|null} 形如「来源：物理 · 2026-10-08」
 */
function sourceLabelOf(m) {
  const s = m && m.source;
  if (!s) return null;
  const parts = [];
  if (s.subjectLabel) parts.push(s.subjectLabel);
  if (s.sourceTime) parts.push(s.sourceTime);
  if (!parts.length) return null;
  return '来源：' + parts.join(' · ');
}

/** 学科 key → 中文名（取不到就原样返回） */
function subjectLabelOfKey(key) {
  if (!key) return '';
  const s = SUBJECTS[key];
  return s ? s.label : String(key);
}

/** 作业状态中文翻译 */
function statusLabelCN(s) {
  if (s === 'poor') return '较差';
  if (s === 'late') return '补交';
  if (s === 'leave') return '请假';
  if (s === 'miss') return '未交';
  return '未达标';
}

/**
 * 作业评价变动 → 导师信箱的「推送 / 更正 / 撤回」。
 *
 * 规则：
 *   · 只有「较差 poor」「未交 miss」才提醒（补交、请假不提醒，见 isNegativeStatus）。
 *   · 新增负面：推送一条提醒（ref 幂等，同一作业同一学生只留一条）。
 *   · 负面之间变动（较差 → 未交）：就地改写已有提醒的文案，不新增、不重置未读。
 *   · 撤销负面（改回优秀/完成，或清除标记）：把已推送的提醒撤回，避免误导导师。
 *
 * @returns {{pushed:number, refreshed:number, retracted:number}} 供审计
 */
function checkHomeworkAlerts(subjectKey, oldData, newData) {
  const stat = { pushed: 0, refreshed: 0, retracted: 0 };
  try {
    if (!oldData) return stat;   // 首次创建/批量导入：无旧数据可对比，跳过避免刷屏
    const oldHw = (oldData && Array.isArray(oldData.homeworks)) ? oldData.homeworks : [];
    const newHw = (newData && Array.isArray(newData.homeworks)) ? newData.homeworks : [];
    const newById = {};
    newHw.forEach(h => { if (h && h.id) newById[h.id] = h; });

    // ① 撤回：旧数据是负面，新数据不再是负面（或整条记录被清空）
    oldHw.forEach(oldItem => {
      if (!oldItem || !oldItem.id) return;
      const oldRecs = (oldItem.records && typeof oldItem.records === 'object') ? oldItem.records : {};
      const nh = newById[oldItem.id];
      const newRecs = (nh && nh.records && typeof nh.records === 'object') ? nh.records : {};
      Object.keys(oldRecs).forEach(sid => {
        if (!isNegativeStatus(oldRecs[sid])) return;
        if (isNegativeStatus(newRecs[sid])) return;      // 仍是负面 → 交给 ② 更正
        const name = studentNameById(subjectKey, sid);
        if (!name) return;
        const ref = 'h:' + subjectKey + '|' + oldItem.id + '|' + sid;
        // 收件人按当前导师关系取；关系已解除则按 ref 全局撤回，避免残留脏消息
        const mentors = mentorsOfStudentName(name);
        stat.retracted += retractSystemMessage(ref, mentors.length ? mentors : null);
      });
    });

    // ② 推送 / 更正
    newHw.forEach(hw => {
      if (!hw || !hw.id || !hw.records || typeof hw.records !== 'object') return;
      const old = oldHw.find(o => o && o.id === hw.id);
      const oldRecs = (old && old.records && typeof old.records === 'object') ? old.records : {};
      Object.keys(hw.records).forEach(sid => {
        const newStatus = hw.records[sid];
        if (!isNegativeStatus(newStatus)) return;
        const wasNegative = isNegativeStatus(oldRecs[sid]);
        if (wasNegative && oldRecs[sid] === newStatus) return;   // 状态没变，无需处理
        const name = studentNameById(subjectKey, sid);
        if (!name) return;
        const mentors = mentorsOfStudentName(name);
        if (!mentors.length) return;
        const title = hw.title || '作业';
        const label = subjectLabelOfKey(subjectKey);
        const srcTime = hw.date || '';
        const text = `【作业提醒】学生「${name}」在《${title}》中被评为${statusLabelCN(newStatus)}，请及时关注并督促。`;
        const source = {
          student: name,
          subject: subjectKey || '',
          subjectLabel: label || '未注明学科',
          sourceTime: srcTime,
          sourceType: 'homework',
          detail: title
        };
        const ref = 'h:' + subjectKey + '|' + hw.id + '|' + sid;   // 幂等：同一作业同一学生只留一条
        // 旧状态也是负面（较差 ↔ 未交）：就地更新原消息，不重复打扰
        if (wasNegative) {
          const n = refreshSystemMessage(ref, mentors, text, source);
          if (n > 0) { stat.refreshed += n; return; }
        }
        mentors.forEach(m => { stat.pushed += pushSystemMessage(m, text, ref, source); });
      });
    });
    return stat;
  } catch (e) { return stat; }
}

/**
 * 检测新增的违纪记录，推送给对应导师。
 * 只推「new 有、old 无」的记录（按 id 集合对比），保证幂等。
 * @returns 本次推送的消息条数（供审计）
 */
function checkViolationAlerts(oldData, newData) {
  try {
    if (!oldData) return 0;   // 首次创建/批量导入：无旧数据可对比，跳过避免刷屏
    const oldV = (oldData && oldData.discipline && Array.isArray(oldData.discipline.violations))
      ? oldData.discipline.violations : [];
    const newV = (newData && newData.discipline && Array.isArray(newData.discipline.violations))
      ? newData.discipline.violations : [];
    const oldIds = new Set(oldV.filter(v => v && v.id).map(v => v.id));
    let pushed = 0;
    newV.forEach(v => {
      if (!v || !v.id || oldIds.has(v.id)) return;
      const name = v.student;
      if (!name) return;
      const mentors = mentorsOfStudentName(name);
      if (!mentors.length) return;
      const detail = (v.content && String(v.content).trim()) ? String(v.content).trim() : (v.type || '违纪');
      const when = `${v.date || ''}${v.period ? ' ' + v.period : ''}`;
      const text = `【违纪提醒】学生「${name}」${when ? when + ' ' : ''}有新的违纪记录：${detail}，请及时关注。`;
      const source = {
        student: name,
        subject: v.subject || '',
        subjectLabel: (v.subject && subjectLabelOfKey(v.subject)) || '学风建设',
        sourceTime: when.trim(),
        sourceType: 'violation',
        detail
      };
      mentors.forEach(m => { pushed += pushSystemMessage(m, text, 'v:' + v.id, source); });
    });
    return pushed;
  } catch (e) { return 0; }
}

/**
 * 检测新增的迟到记录，推送给对应导师。
 * late 结构：{ [学生名]: { [日期]: [时段...] } }，只推「new 有、old 无」的（学生+日期+时段）组合，保证幂等。
 * @returns 本次推送的消息条数（供审计）
 */
function checkLateAlerts(oldData, newData) {
  try {
    if (!oldData) return 0;   // 首次创建/批量导入：无旧数据可对比，跳过避免刷屏
    const oldLate = (oldData && oldData.discipline && oldData.discipline.late) || {};
    const newLate = (newData && newData.discipline && newData.discipline.late) || {};
    let pushed = 0;
    Object.keys(newLate).forEach(name => {
      const newDays = newLate[name] || {};
      const oldDays = oldLate[name] || {};
      Object.keys(newDays).forEach(date => {
        const newPs = Array.isArray(newDays[date]) ? newDays[date] : [];
        const oldPs = Array.isArray(oldDays[date]) ? oldDays[date] : [];
        newPs.forEach(p => {
          if (oldPs.indexOf(p) >= 0) return;   // 旧数据已有该时段 → 非新增
          const mentors = mentorsOfStudentName(name);
          if (!mentors.length) return;
          const text = `【迟到提醒】学生「${name}」于 ${date} ${p} 迟到，请及时关注。`;
          const ref = 'l:' + name + '|' + date + '|' + p;
          const source = {
            student: name,
            subject: '',
            subjectLabel: '学风建设',
            sourceTime: date + ' ' + p,
            sourceType: 'late',
            detail: '迟到'
          };
          mentors.forEach(m => { pushed += pushSystemMessage(m, text, ref, source); });
        });
      });
    });
    return pushed;
  } catch (e) { return 0; }
}

/**
 * 检测新增的巡堂记录，推送给对应导师。
 * 巡堂记录（patrols）无 student 字段，采用「在 content 中匹配关注学生姓名」的方式定位导师（兜底）。
 * 只推「new 有、old 无」的记录（按 id 集合对比），保证幂等。
 * @returns 本次推送的消息条数（供审计）
 */
function checkPatrolAlerts(oldData, newData) {
  try {
    if (!oldData) return 0;   // 首次创建/批量导入：无旧数据可对比，跳过避免刷屏
    const oldP = (oldData && oldData.discipline && Array.isArray(oldData.discipline.patrols))
      ? oldData.discipline.patrols : [];
    const newP = (newData && newData.discipline && Array.isArray(newData.discipline.patrols))
      ? newData.discipline.patrols : [];
    const oldIds = new Set(oldP.filter(p => p && p.id).map(p => p.id));
    let pushed = 0;
    newP.forEach(p => {
      if (!p || !p.id || oldIds.has(p.id)) return;
      const content = String(p.content || '').trim();
      if (!content) return;
      // 从巡堂内容中匹配被关注的、且姓名确实出现在内容里的学生，避免误推
      const names = allFocusedStudentNames();
      const hitNames = names.filter(n => n && content.indexOf(n) >= 0);
      if (!hitNames.length) return;   // 内容未提及任何关注学生 → 无法定位导师，跳过
      const when = `${p.date || ''}${p.period ? ' ' + p.period : ''}`;
      // 去重：同一学生可能被多个导师关注，只推一次给每个导师
      const seenMentors = new Set();
      hitNames.forEach(name => {
        const mentors = mentorsOfStudentName(name);
        mentors.forEach(m => {
          if (seenMentors.has(m)) return;
          seenMentors.add(m);
          const text = `【巡堂提醒】${when ? when + ' ' : ''}巡堂发现涉及学生「${name}」的情况：${content}，请及时关注。`;
          const source = {
            student: name,
            subject: '',
            subjectLabel: '学风建设',
            sourceTime: when.trim(),
            sourceType: 'patrol',
            detail: content.slice(0, 80)
          };
          pushSystemMessage(m, text, 'p:' + p.id, source);
          pushed++;
        });
      });
    });
    return pushed;
  } catch (e) { return 0; }
}

/**
 * 检测新增的宿舍卫生记录，推送给涉及学生的导师。
 * dormChecks：[{id,dormId,dormNo,date,content,students:[]}]，students 为空表示全宿舍，
 * 此时用 dorms 里该宿舍的 members 定位导师。只推「new 有、old 无」的记录（按 id 对比），保证幂等。
 * @returns 本次推送的消息条数（供审计）
 */
function checkDormAlerts(oldData, newData) {
  try {
    if (!oldData) return 0;   // 首次创建/批量导入：无旧数据可对比，跳过避免刷屏
    const oldC = (oldData && oldData.discipline && Array.isArray(oldData.discipline.dormChecks))
      ? oldData.discipline.dormChecks : [];
    const newC = (newData && newData.discipline && Array.isArray(newData.discipline.dormChecks))
      ? newData.discipline.dormChecks : [];
    const oldIds = new Set(oldC.filter(x => x && x.id).map(x => x.id));
    const dorms = (newData && newData.discipline && Array.isArray(newData.discipline.dorms))
      ? newData.discipline.dorms : [];
    const memOf = id => {
      const dm = dorms.find(x => x && x.id === id);
      return dm && Array.isArray(dm.members) ? dm.members : [];
    };
    let pushed = 0;
    newC.forEach(r => {
      if (!r || !r.id || oldIds.has(r.id)) return;
      const content = String(r.content || '').trim();
      if (!content) return;                       // 清空/无内容不推送
      const names = (Array.isArray(r.students) && r.students.length) ? r.students : memOf(r.dormId);
      if (!names.length) return;
      const mentors = new Set();
      names.forEach(n => { if (n) mentorsOfStudentName(n).forEach(m => mentors.add(m)); });
      if (!mentors.size) return;
      const when = String(r.date || '');
      const text = `【宿舍卫生提醒】宿舍 ${r.dormNo || ''} 于 ${when} 的内务检查记录：${content}（涉及学生：${names.join('、')}），请提醒学生整理内务。`;
      mentors.forEach(m => {
        const source = {
          student: names[0] || '',
          subject: '',
          subjectLabel: '学风建设',
          sourceTime: when,
          sourceType: 'dorm',
          detail: content.slice(0, 80)
        };
        pushed += pushSystemMessage(m, text, 'd:' + r.id, source);
      });
    });
    return pushed;
  } catch (e) { return 0; }
}

/** 关注学生全集（用于巡堂内容姓名匹配），读取异常时返回空数组 */
function allFocusedStudentNames() {
  try {
    const md = JX.readFile(MENTOR_DATA_FILE);
    if (!md || !md.focusedStudents || typeof md.focusedStudents !== 'object') return [];
    const set = new Set();
    Object.keys(md.focusedStudents).forEach(acc => {
      const list = md.focusedStudents[acc];
      if (Array.isArray(list)) list.forEach(n => { if (n) set.add(n); });
    });
    return Array.from(set);
  } catch (e) { return []; }
}

/** 全体「教师」账号集合：学科账号 ∪ 导师名单（含德育干事） */
function teacherIds() {
  const set = new Set(Object.keys(SUBJECTS));
  try {
    const md = JX.readFile(MENTOR_DATA_FILE);
    if (md && md.teachers && typeof md.teachers === 'object') {
      Object.keys(md.teachers).forEach(n => set.add(n));
    }
  } catch (e) {}
  return set;
}
function isTeacherAccount(id) { return teacherIds().has(id); }

/** 通讯录：返回给前端做「选择发送对象」的下拉分组 */
function buildRoster() {
  const teachers = [];
  // 学科教师
  Object.keys(SUBJECTS).forEach(key => {
    teachers.push({ id: key, label: SUBJECTS[key].label + '教师', group: '学科教师' });
  });
  // 导师教师（含德育干事「学风建设」）
  try {
    const md = JX.readFile(MENTOR_DATA_FILE);
    if (md && md.teachers && typeof md.teachers === 'object') {
      Object.keys(md.teachers).forEach(name => {
        if (teachers.some(t => t.id === name)) return;
        teachers.push({ id: name, label: name + '（导师）', group: '导师 / 德育' });
      });
    }
  } catch (e) {}
  return {
    all: { id: '@all', label: '所有教师（群发）' },
    admin: { id: ADMIN_ACCOUNT, label: '管理员', group: '系统' },
    teachers
  };
}

/* =====================================================================
   管理员「账号使用情况」统计辅助
   —— 口径说明见 usagecore.js 顶部注释
   ===================================================================== */

/** 账号角色判定（与登录时的role保持一致） */
function roleOfAccount(id) {
  if (id === ADMIN_ACCOUNT) return 'admin';
  if (id === FAMILY_ACCOUNT) return 'family';
  if (id === DISCIPLINE_ACCOUNT) return 'discipline';
  if (SUBJECTS[id]) return 'subject';
  if (isTeacherAccount(id)) return 'mentor';
  return 'unknown';
}

/** 账号目录：稳定的展示顺序（管理员 → 家长/德育 → 学科教师 → 导师） */
function usageDirectory() {
  const dir = [];
  const push = (id, label, group) => dir.push({ id, label, group, role: roleOfAccount(id) });
  push(ADMIN_ACCOUNT, accountLabel(ADMIN_ACCOUNT), '系统');
  push(FAMILY_ACCOUNT, '家长查询', '系统');
  push(DISCIPLINE_ACCOUNT, accountLabel(DISCIPLINE_ACCOUNT), '德育');
  Object.keys(SUBJECTS).forEach(key => push(key, SUBJECTS[key].label + '教师', '学科教师'));
  try {
    const md = JX.readFile(MENTOR_DATA_FILE);
    if (md && md.teachers && typeof md.teachers === 'object') {
      Object.keys(md.teachers).forEach(name => {
        if (dir.some(d => d.id === name)) return;
        push(name, name, '导师');
      });
    }
  } catch (e) { /* 忽略 */ }
  // 统计文件里出现过、但目录里已不在的账号（历史账号也要能查）
  try {
    const known = UC.db().accounts || {};
    Object.keys(known).forEach(id => {
      if (id === '@all') return;
      if (dir.some(d => d.id === id)) return;
      push(id, accountLabel(id), '历史账号');
    });
  } catch (e) { /* 忽略 */ }
  return dir;
}

/** 导师名下记录的字节数（按 processRecords/communicateRecords/familyRecords 的 teacher 归属） */
function mentorOwnedBytes(id, md) {
  let bytes = 0;
  try {
    const buckets = ['processRecords', 'communicateRecords', 'familyRecords'];
    for (const b of buckets) {
      const arr = Array.isArray(md[b]) ? md[b] : [];
      for (const r of arr) {
        if (r && r.teacher === id) bytes += Buffer.byteLength(JSON.stringify(r), 'utf8');
      }
    }
    // 违纪记录通常由「学风建设」/管理员登记：管理员与德育账号计入
    if ((id === DISCIPLINE_ACCOUNT || id === ADMIN_ACCOUNT) && md.discipline) {
      bytes += Buffer.byteLength(JSON.stringify(md.discipline), 'utf8');
    }
  } catch (e) { /* 忽略 */ }
  return bytes;
}

// 「当前存储占用」30 秒内的统计结果缓存，避免管理员反复刷新时重复读大文件
let _storageCache = { t: 0, map: {}, files: {} };
function usageStorageMap() {
  const now = Date.now();
  if (_storageCache.t && now - _storageCache.t < 30000) return _storageCache;
  const files = {};
  const map = {};
  try {
    let md = null;
    try { md = JX.readFile(MENTOR_DATA_FILE); } catch (e) { md = null; }
    const dir = usageDirectory();
    for (const d of dir) {
      if (d.role === 'subject') map[d.id] = UC.fileBytes(SUBJECTS[d.id].file);
      else if (d.role === 'mentor') map[d.id] = md ? mentorOwnedBytes(d.id, md) : 0;
      else if (d.role === 'discipline') map[d.id] = md ? mentorOwnedBytes(d.id, md) : 0;
      else if (d.role === 'admin') {
        map[d.id] = UC.fileBytes(COMMON_DATA_FILE) + UC.fileBytes(MESSAGE_DATA_FILE) + UC.fileBytes(MENTOR_DATA_FILE);
      } else map[d.id] = 0;
    }
    // 各数据文件总体积（用于页头概览）
    let total = UC.fileBytes(COMMON_DATA_FILE) + UC.fileBytes(MESSAGE_DATA_FILE) + UC.fileBytes(MENTOR_DATA_FILE);
    for (const k of Object.keys(SUBJECTS)) total += UC.fileBytes(SUBJECTS[k].file);
    files.total = total;
    files.usage = UC.fileBytes(UC.FILE);
  } catch (e) { /* 忽略 */ }
  _storageCache = { t: now, map, files };
  return _storageCache;
}

/**
 * 解析时间范围。
 * @returns {{fromTs:number, toTs:number, keys:string[]|null, label:string}}
 *          keys=null 表示「全部时间」（直接取全周期累计值，不再按天汇总）
 */
function resolveUsageRange(range, customFrom, customTo) {
  const now = Date.now();
  const startOf = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const DAY = 24 * 60 * 60 * 1000;
  let fromTs, toTs, label;
  switch (range) {
    case 'today':
      fromTs = startOf(now); toTs = now; label = '今日'; break;
    case 'week': {   // 本周一 00:00 起
      const d = new Date(now); const dow = d.getDay() || 7;
      fromTs = startOf(now - (dow - 1) * DAY); toTs = now; label = '本周'; break;
    }
    case 'month': {  // 本月 1 日 00:00 起
      const d = new Date(now); fromTs = startOf(new Date(d.getFullYear(), d.getMonth(), 1).getTime());
      toTs = now; label = '本月'; break;
    }
    case '7d':
      fromTs = startOf(now - 6 * DAY); toTs = now; label = '近 7 天'; break;
    case '30d':
      fromTs = startOf(now - 29 * DAY); toTs = now; label = '近 30 天'; break;
    case 'all':
      return { fromTs: 0, toTs: now, keys: null, label: '全部时间' };
    case 'custom':
    default: {
      const f = String(customFrom || '').trim();
      const t = String(customTo || '').trim();
      const parse = s => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
        if (!m) return NaN;
        return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
      };
      const ft = parse(f), tt = parse(t);
      if (isNaN(ft) || isNaN(tt)) { fromTs = startOf(now - 29 * DAY); toTs = now; label = '近 30 天'; }
      else {
        fromTs = Math.min(ft, tt);
        toTs = Math.max(ft, tt) + DAY - 1;   // 含当天 23:59:59.999
        label = `${f} ~ ${t}`;
      }
      break;
    }
  }
  return { fromTs, toTs, keys: UC.dateKeysBetween(fromTs, toTs), label };
}

/** CSV 单元格转义（防止逗号/引号/换行破坏格式，并阻断 Excel 公式注入） */
function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // 公式注入防护
  s = s.replace(/"/g, '""');
  return /[",\n\r]/.test(s) ? `"${s}"` : s;
}

// ---- 账号密码权威校验（服务端，避免前端时序/篡改漏洞） ----
// 日期动态密码已禁用；学科账号必须显式配置密码。
function dynamicPassword() { return null; }
const ADMIN_ACCOUNT = 'admin';
const secret = require('./lib/local-secrets');
const ADMIN_PASSWORD = secret('admin');
const FAMILY_ACCOUNT = 'family';
const FAMILY_PASSWORD = secret('family');
// 德育干事账号（原在移动端硬编码，现统一由服务端裁决）
const DISCIPLINE_ACCOUNT = '学风建设';
const DISCIPLINE_PASSWORD = secret('discipline');
// 导师系统教师默认密码
const DEFAULT_TEACHER_PASSWORD = secret('teacher');

// =====================================================================
// 自定义「教学系统账号」：admin 可增删，密码 SHA-256 加盐哈希存储（不存明文）
// 存储于公共数据 教学数据_公共.json 的 customAccounts 字段，与学科账号固定密码（accounts）分离。
//   customAccounts[账号名] = { label, salt, hash, createdAt }
// 每个自定义账号拥有独立数据空间：教学数据_自定义_<账号名>.json
// =====================================================================
function sha256(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }
function hashPassword(salt, password) { return sha256(salt + ':' + String(password)); }

// 读取自定义账号表（从公共数据）
function readCustomAccounts() {
  const common = readCommon();
  return (common && common.customAccounts && typeof common.customAccounts === 'object') ? common.customAccounts : {};
}
// 写自定义账号表（返回写入后的公共数据对象）
function writeCustomAccounts(accounts, immediate) {
  let common = readCommon();
  if (!common || typeof common !== 'object') common = {};
  common.customAccounts = accounts;
  writeCommon(common, immediate);
}
// 判断某账号名是否为自定义教学账号
function isCustomAccount(name) {
  const accs = readCustomAccounts();
  return !!(accs && accs[name]);
}
// 校验自定义账号密码（哈希比对）；非自定义账号返回 null
function verifyCustomAccount(name, pass) {
  const accs = readCustomAccounts();
  const a = accs && accs[name];
  if (!a || !a.hash || !a.salt) return null;
  return hashPassword(a.salt, pass) === a.hash;
}
// 某账号是否设置了固定密码（读公共数据 accounts）
function accountFixedPassword(accountKey) {
  try {
    const common = readCommon();
    const acc = common && common.accounts && common.accounts[accountKey];
    if (acc && acc.custom && acc.password) return String(acc.password);
  } catch (e) {}
  return null;
}
// 权威校验某账号密码（固定密码优先，一旦设置动态密码永久失效）
function verifyAccountPassword(accountKey, pass) {
  const fixed = accountFixedPassword(accountKey);
  if (fixed !== null) return pass === fixed;               // 有固定密码：只认固定密码
  if (accountKey === ADMIN_ACCOUNT) return pass === ADMIN_PASSWORD;
  if (accountKey === FAMILY_ACCOUNT) return pass === FAMILY_PASSWORD;
  return false;                       // 未配置账号拒绝登录
}

// ---- 备份相关 ----
function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function ensureBackupDir() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

/* =====================================================================
   四类备份 —— 数据快照采集（喂给 backup-core）
   ---------------------------------------------------------------------
   全量快照：所有学科 + 公共 + 消息 + 导师共享 + 各导师私有，键=数据块名。
   个人快照：仅当前账户自己的数据（学科=该科文件；导师=共享+本人私有；
             管理员=全部；家长=全部公共+消息，不含他人私有）。
   采集结果形如 { 键名: JSON对象 }，统一由 backup-core 序列化落盘。
   ===================================================================== */
// 读取某文件为对象（文件不存在返回 null），兼容 jxcore 内存视图
function readDataObject(file) {
  const cached = JX.readFile(file);
  if (cached !== null) return cached;
  if (fs.existsSync(file)) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  }
  return null;
}
// 全量快照：所有用户数据（系统级周/月备份用）
function collectAllBlocks() {
  const blocks = {};
  for (const key of Object.keys(SUBJECTS)) {
    const d = readDataObject(SUBJECTS[key].file);
    if (d !== null) blocks[SUBJECTS[key].label] = d;
  }
  const common = readDataObject(COMMON_DATA_FILE);
  if (common !== null) blocks['公共数据'] = common;
  const msg = readDataObject(MESSAGE_DATA_FILE);
  if (msg !== null) blocks['站内消息'] = msg;
  const mentor = readDataObject(MENTOR_DATA_FILE);
  if (mentor !== null) blocks['导师共享'] = mentor;
  // 各导师私有记录文件
  try {
    const files = fs.readdirSync(ROOT).filter(f => /^教学数据_导师_.+\.json$/.test(f));
    for (const f of files) {
      const d = readDataObject(path.join(ROOT, f));
      if (d !== null) blocks['导师私有_' + f.replace(/^教学数据_导师_/, '').replace(/\.json$/, '')] = d;
    }
  } catch (e) {}
  blocks._meta = { type: 'full', generatedAt: new Date().toISOString(), account: 'all' };
  return blocks;
}
// 个人快照：仅当前账户自己的数据（用户手动/个人自动备份用）
function collectUserBlocks(account, role) {
  const blocks = {};
  blocks._meta = { type: 'user', generatedAt: new Date().toISOString(), account, role };
  if (role === 'admin') {
    // 管理员手动备份 = 全量
    return collectAllBlocks();
  }
  if (role === 'mentor' || role === 'discipline') {
    const shared = readDataObject(MENTOR_DATA_FILE);
    if (shared !== null) blocks['导师共享'] = shared;
    const priv = readMentorPrivate(account);
    if (priv && Object.keys(priv).length) blocks['导师私有'] = priv;
    return blocks;
  }
  if (role === 'family') {
    const common = readDataObject(COMMON_DATA_FILE);
    if (common !== null) blocks['公共数据'] = common;
    const msg = readDataObject(MESSAGE_DATA_FILE);
    if (msg !== null) blocks['站内消息'] = msg;
    return blocks;
  }
  // 学科教师：仅本人学科数据
  const subj = subjectOf(account);
  const d = readDataObject(dataFileOf(subj));
  if (d !== null) blocks[subjectLabel(subj)] = d;
  return blocks;
}
// 把某类备份的快照写回（恢复用）：blocks 键名 → 目标文件
function restoreBlocks(blocks) {
  if (!blocks || typeof blocks !== 'object') return { ok: false, error: '备份内容为空或格式错误' };
  const label2file = {};
  for (const key of Object.keys(SUBJECTS)) label2file[SUBJECTS[key].label] = SUBJECTS[key].file;
  label2file['公共数据'] = COMMON_DATA_FILE;
  label2file['站内消息'] = MESSAGE_DATA_FILE;
  label2file['导师共享'] = MENTOR_DATA_FILE;
  const metaAccount = blocks._meta && blocks._meta.account;
  let restored = 0;
  for (const key of Object.keys(blocks)) {
    if (key === '_meta') continue;
    if (key.startsWith('导师私有_')) {
      const acc = key.replace(/^导师私有_/, '');
      const f = mentorPrivateFile(acc);
      if (f) { JX.forgetFile(f); JX.writeFile(f, blocks[key], true); restored++; }
      continue;
    }
    if (key === '导师私有' && metaAccount && metaAccount !== 'all') {
      // 个人快照里的「导师私有」块：按 _meta.account 恢复
      const f = mentorPrivateFile(metaAccount);
      if (f) { JX.forgetFile(f); JX.writeFile(f, blocks[key], true); restored++; }
      continue;
    }
    const file = label2file[key];
    if (!file) continue;
    JX.forgetFile(file);
    JX.writeFile(file, blocks[key], true);
    restored++;
  }
  return { ok: true, restored };
}
// 初始化 backup-core：注入全量快照采集器
BC.init(collectAllBlocks);
function listBackups(subject) {
  const label = subjectLabel(subject);
  try {
    ensureBackupDir();
    // 只返回当前学科的备份文件：
    //  - 物理：匹配「教学数据备份_物理_」前缀；此外兼容早期单科版本遗留的「教学数据备份_时间戳」（不带学科名，也属于物理）
    //  - 其他学科：匹配「教学数据备份_学科_」前缀
    return fs.readdirSync(BACKUP_DIR)
      .filter(f => {
        if (!f.endsWith('.json')) return false;
        if (label === '物理') {
          return f.startsWith('教学数据备份_物理_') || /^教学数据备份_\d{8}-\d{6}(?:_\d+)?\.json$/.test(f);
        }
        return f.startsWith(`教学数据备份_${label}_`);
      })
      .sort()
      .reverse();
  } catch (e) { return []; }
}
function createBackup(subject) {
  const dataFile = dataFileOf(subject);
  const label = subjectLabel(subject);
  if (!fs.existsSync(dataFile)) return { ok: false, error: '当前尚无数据文件可备份' };
  ensureBackupDir();
  let name = `教学数据备份_${label}_${stamp()}.json`;
  // 同一秒内多次备份时，追加序号避免覆盖
  if (fs.existsSync(path.join(BACKUP_DIR, name))) {
    const base = name.replace(/\.json$/, '');
    let i = 2;
    while (fs.existsSync(path.join(BACKUP_DIR, `${base}_${i}.json`))) i++;
    name = `${base}_${i}.json`;
  }
  fs.copyFileSync(dataFile, path.join(BACKUP_DIR, name));
  return { ok: true, file: name };
}
function restoreBackup(subject, file) {
  const dataFile = dataFileOf(subject);
  const label = subjectLabel(subject);
  if (!file || !/^[\u4e00-\u9fa5A-Za-z0-9._-]+\.json$/.test(file)) {
    return { ok: false, error: '非法的备份文件名' };
  }
  // 校验该备份是否属于当前学科，防止跨学科恢复
  const belongs = (label === '物理')
    ? (file.startsWith('教学数据备份_物理_') || /^教学数据备份_\d{8}-\d{6}(?:_\d+)?\.json$/.test(file))
    : file.startsWith(`教学数据备份_${label}_`);
  if (!belongs) return { ok: false, error: '该备份不属于当前学科，无法恢复' };
  const src = path.join(BACKUP_DIR, file);
  if (!fs.existsSync(src)) return { ok: false, error: '备份文件不存在' };
  // 恢复前先自动备份当前数据，避免误覆盖丢失
  let safetyNote = '';
  if (fs.existsSync(dataFile)) {
    let safety = `恢复前自动备份_${label}_${stamp()}.json`;
    if (fs.existsSync(path.join(BACKUP_DIR, safety))) {
      const base = safety.replace(/\.json$/, '');
      let i = 2;
      while (fs.existsSync(path.join(BACKUP_DIR, `${base}_${i}.json`))) i++;
      safety = `${base}_${i}.json`;
    }
    fs.copyFileSync(dataFile, path.join(BACKUP_DIR, safety));
    safetyNote = '（恢复前已自动备份当前数据到：' + safety + '）';
  }
  fs.copyFileSync(src, dataFile);
  return { ok: true, note: safetyNote };
}

// ---- 家长（family）跨学科汇总 ----
// 作业状态标签映射（与前端 homeworks.records 一致）
const HW_STATUS = {
  excellent: '优秀', done: '按时', poor: '较差',
  late: '补交', absent: '缺交', leave: '请假',
};
// 按姓名跨学科聚合所有学生：每科 {成绩(最近一次)、积分(总分)、作业(统计)}
function familySummary() {
  const byName = {}; // name -> { name, classes:Set, subjects:{} }
  const deletedSet = new Set(); // 被删除学生姓名（跨学科累计）
  Object.entries(SUBJECTS).forEach(([key, s]) => {
    const file = s.file;
    if (!fs.existsSync(file)) return;
    let d = null;
    // 走 jxcore 一致性视图：优先内存最新值，避免节流写入窗口内读到旧内容
    d = JX.readFile(file);
    if (d === null) { try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return; } }
    const students = d.students || [];
    // studentId -> name 映射
    const id2name = {};
    students.forEach(st => { if (st && st.name) id2name[st.id] = st.name; });
    // 积分总分（points: [{studentId, points}]）
    const pointSum = {};
    (d.points || []).forEach(p => {
      const nm = id2name[p.studentId];
      if (!nm) return;
      pointSum[nm] = (pointSum[nm] || 0) + (Number(p.points) || 0);
    });
    // 作业统计（homeworks: [{records:{studentId:status}, scores:{studentId:score}}]）
    const hwStat = {}; // name -> { total, excellent, done, poor, late, absent, leave, sumScore }
    (d.homeworks || []).forEach(h => {
      const rec = h.records || {};
      const sc = h.scores || {};
      Object.keys(rec).forEach(sid => {
        const nm = id2name[sid];
        if (!nm) return;
        if (!hwStat[nm]) hwStat[nm] = { total: 0, excellent: 0, done: 0, poor: 0, late: 0, absent: 0, leave: 0, sumScore: 0 };
        hwStat[nm].total++;
        const st = rec[sid];
        if (st === 'excellent') hwStat[nm].excellent++;
        else if (st === 'done') hwStat[nm].done++;
        else if (st === 'poor') hwStat[nm].poor++;
        else if (st === 'late') hwStat[nm].late++;
        else if (st === 'miss' || st === 'absent') hwStat[nm].absent++;
        else if (st === 'leave') hwStat[nm].leave++;
      });
      Object.keys(sc).forEach(sid => {
        const nm = id2name[sid];
        if (!nm) return;
        if (!hwStat[nm]) hwStat[nm] = { total: 0, excellent: 0, done: 0, poor: 0, late: 0, absent: 0, leave: 0, sumScore: 0 };
        hwStat[nm].sumScore += (Number(sc[sid]) || 0);
      });
    });
    // 最近一次考试成绩（exams 按 date 排序取最后一条含该生记录的）
    const lastScore = {};
    const exams = (d.exams || []).slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    exams.forEach(ex => {
      (ex.records || []).forEach(r => {
        const nm = id2name[r.studentId];
        if (!nm) return;
        const sc = Number(r.score);
        if (!isFinite(sc) || sc < 0) return; // 缺考(留空/负数标记)不计入，避免拉低平均分
        lastScore[nm] = { name: ex.name, date: ex.date, score: sc, fullScore: ex.fullScore };
      });
    });
    // 汇总到 byName（区分在校 / 被删除）
    students.forEach(st => {
      if (!st || !st.name) return;
      const nm = st.name;
      if (st.deleted) deletedSet.add(nm);
      if (!byName[nm]) byName[nm] = { name: nm, classes: new Set(), subjects: {} };
      if (st.class) byName[nm].classes.add(st.class);
      byName[nm].subjects[s.label] = {
        points: pointSum[nm] || 0,
        lastExam: lastScore[nm] || null,
        homework: hwStat[nm] || { total: 0, excellent: 0, done: 0, poor: 0, late: 0, absent: 0, leave: 0, sumScore: 0 },
      };
    });
  });
  // 转成数组输出（在校 / 被删除分离）
  const allList = Object.values(byName).map(x => ({
    name: x.name,
    classes: Array.from(x.classes),
    subjects: x.subjects,
    deleted: deletedSet.has(x.name),
  })).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  const students = allList.filter(st => !st.deleted).map(({ deleted, ...rest }) => rest);
  const deletedStudents = allList.filter(st => st.deleted).map(({ deleted, ...rest }) => rest);
  const subjectLabels = Object.values(SUBJECTS).map(s => s.label).filter(l => {
    return allList.some(st => st.subjects[l]);
  }).sort((a, b) => subjectOrderIndex(a) - subjectOrderIndex(b));
  return { ok: true, subjects: subjectLabels, students, deletedStudents };
}

// 按姓名跨学科聚合单个学生的全部明细：考试成绩/阶段测试/作业记录/积分明细/历史阶段
function familyDetail(name) {
  if (!name) return { ok: false, error: '缺少学生姓名' };
  const subjects = [];
  Object.entries(SUBJECTS).forEach(([key, s]) => {
    const file = s.file;
    if (!fs.existsSync(file)) return;
    let d = null;
    d = JX.readFile(file);
    if (d === null) { try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return; } }
    const st = (d.students || []).find(t => t && t.name === name);
    if (!st) return;
    const sid = st.id;
    const byDateAsc = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));
    // 考试成绩（每次含该生成绩的考试）
    const exams = (d.exams || []).slice().sort(byDateAsc).map(ex => {
      const r = (ex.records || []).find(x => x.studentId === sid);
      if (!r) return null;
      return { name: ex.name || '', date: ex.date || '', score: (r.score == null ? null : r.score), fullScore: (ex.fullScore == null ? null : ex.fullScore) };
    }).filter(Boolean);
    // 阶段测试
    const quizs = (d.quizs || []).slice().sort(byDateAsc).map(qz => {
      const r = (qz.records || []).find(x => x.studentId === sid);
      if (!r) return null;
      return { name: qz.name || '', date: qz.date || '', score: (r.score == null ? null : r.score), fullScore: (qz.fullScore == null ? null : qz.fullScore) };
    }).filter(Boolean);
    // 作业记录（评价状态 + 评分）
    const homework = (d.homeworks || []).slice().sort(byDateAsc).map(h => {
      const status = (h.records || {})[sid];
      const score = (h.scores || {})[sid];
      if (status == null && score == null) return null;
      return { title: h.title || '', date: h.date || '', status: (status == null ? '' : status), score: (score == null ? null : score) };
    }).filter(Boolean);
    // 积分明细（按时间正序）+ 总分
    const points = (d.points || []).filter(p => p.studentId === sid).slice().sort(byDateAsc)
      .map(p => ({ date: p.date || '', type: p.type || '', points: (Number(p.points) || 0), note: p.note || '' }));
    const pointsTotal = points.reduce((sum, p) => sum + p.points, 0);
    // 历史阶段积分（清算存档：该生阶段总分 + 评语）
    const stages = (d.pointStages || []).map(stage => {
      const recs = (stage.records || []).filter(p => p.studentId === sid);
      const comment = (stage.studentComments || {})[sid] || '';
      if (recs.length === 0 && !comment) return null;
      const total = recs.reduce((sum, p) => sum + (Number(p.points) || 0), 0);
      return { name: stage.name || '', clearedDate: stage.clearedDate || '', total, comment };
    }).filter(Boolean);
    subjects.push({ key, label: s.label, class: (st.class || ''), exams, quizs, homework, points, pointsTotal, stages });
  });
  subjects.sort((a, b) => subjectOrderIndex(a.label) - subjectOrderIndex(b.label));
  return { ok: true, name, subjects };
}

// =====================================================================
// AI 分析（DeepSeek）—— 学生档案的成长分析 + 学科评价
// =====================================================================
/**
 * 读取 AI 配置。
 * 安全约定：apiKey 优先取自环境变量 DEEPSEEK_API_KEY，配置文件里不再明文存放密钥。
 * 这样即使把整个目录拷给别人或误传到网盘，也不会泄露 sk- 密钥。
 * Windows 设置方法（管理员 PowerShell，一次生效）：
 *   setx DEEPSEEK_API_KEY "sk-xxxxx"
 * 临时生效（当前命令行窗口）：
 *   set DEEPSEEK_API_KEY=sk-xxxxx
 */
function readAIConfig() {
  try {
    if (!fs.existsSync(AI_CONFIG_FILE)) return null;
    const cfg = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
    const envKey = (process.env.DEEPSEEK_API_KEY || '').trim();
    if (envKey) cfg.apiKey = envKey;
    return cfg;
  } catch (e) { return null; }
}

// ---- AI 助手每日限流（按账号）----
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function readAIUsage() {
  try {
    if (!fs.existsSync(AI_USAGE_FILE)) return {};
    return JSON.parse(fs.readFileSync(AI_USAGE_FILE, 'utf8'));
  } catch (e) { return {}; }
}
// 每个账号每日上限：优先 perUser 单独配置，其次全局 dailyLimit，最后默认 AI_DAILY_LIMIT(10)
function aiDailyLimit(user) {
  const cfg = readAIConfig();
  const key = String(user || '').trim();
  // 单独账户配置优先
  if (key && cfg && cfg.perUser && cfg.perUser[key] != null) {
    const n = parseInt(cfg.perUser[key], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const g = cfg && cfg.dailyLimit != null ? parseInt(cfg.dailyLimit, 10) : NaN;
  return (Number.isFinite(g) && g > 0) ? g : AI_DAILY_LIMIT;
}
// 返回该账号今日剩余次数
function aiRemaining(user) {
  const key = String(user || '').trim();
  if (!key) return aiDailyLimit(key);
  const usage = readAIUsage();
  const day = usage[key] || {};
  const used = day.date === todayStr() ? (day.count || 0) : 0;
  return Math.max(0, aiDailyLimit(key) - used);
}
// 记录一次调用（成功/失败均计数，避免恶意绕过）
function aiRecordUse(user) {
  const key = String(user || '').trim();
  if (!key) return;
  const usage = readAIUsage();
  const day = usage[key] || {};
  if (day.date !== todayStr()) { day.date = todayStr(); day.count = 0; }
  day.count = (day.count || 0) + 1;
  usage[key] = day;
  try {
    const tmp = AI_USAGE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(usage, null, 2), 'utf8');
    fs.renameSync(tmp, AI_USAGE_FILE);
  } catch (e) {}
}

// 聚合某个学生的全部档案数据（导师系统 + 各学科），返回纯文本描述供 AI 分析
function buildStudentProfile(name) {
  let mentor = {};
  try {
    if (fs.existsSync(MENTOR_DATA_FILE)) mentor = JSON.parse(fs.readFileSync(MENTOR_DATA_FILE, 'utf8'));
  } catch (e) {}
  const PA = mentor.personalArchive || { initial: {}, weekly: {} };
  const init = PA.initial[name] || null;
  const weeklyList = (PA.weekly[name] || []).slice().sort((a, b) => String(a.week || '').localeCompare(String(b.week || ''), 'zh'));
  const processRecords = (mentor.processRecords || []).filter(r => r.student === name);
  const communicateRecords = (mentor.communicateRecords || []).filter(r => r.student === name);
  const familyRecords = (mentor.familyRecords || []).filter(r => r.student === name);
  const disc = mentor.discipline || {};
  const violations = (disc.violations || []).filter(v => v.student === name);
  const lateMap = (disc.late || {})[name] || {};

  // 各科学习明细
  const subjects = familyDetail(name).subjects || [];

  const lines = [];
  lines.push('学生姓名：' + name);

  if (init) {
    lines.push('\n【初始建档信息】');
    if (init.className) lines.push('班级：' + init.className);
    if (init.subjectCombo) lines.push('选科组合：' + init.subjectCombo);
    if (init.basis) lines.push('基本情况：' + init.basis);
    if (init.learning) lines.push('学习情况：' + init.learning);
    if (init.status) lines.push('学习状态：' + init.status);
    if (init.taskComplete) lines.push('任务安排与完成：' + init.taskComplete);
    if (init.taskProblem) lines.push('问题与原因：' + init.taskProblem);
    if (init.examName) lines.push('近期考试：' + init.examName + (init.examDate ? '（' + init.examDate + '）' : ''));
    if (init.examPerformance) lines.push('考试表现：' + init.examPerformance);
    if (init.measures) lines.push('导师已采取措施：' + init.measures);
    if (init.measuresEffect) lines.push('效果与后续：' + init.measuresEffect);
    if (init.familyInfo) lines.push('家庭情况：' + init.familyInfo);
    if (init.familyComm) lines.push('家校沟通：' + init.familyComm);
    if (init.summary) lines.push('小结：' + init.summary);
    if (init.nextFocus) lines.push('下一步重点：' + init.nextFocus);
  }

  if (weeklyList.length) {
    lines.push('\n【周跟进记录】（共 ' + weeklyList.length + ' 周）');
    weeklyList.forEach(w => {
      const parts = ['第' + (w.week || '—') + '周'];
      if (w.weekFocus) parts.push('重点：' + w.weekFocus);
      if (w.taskOverall) parts.push('完成总体：' + w.taskOverall);
      if (w.taskIssue) parts.push('主要问题：' + w.taskIssue);
      if (w.taskReason) parts.push('原因分析：' + w.taskReason);
      if (w.taskMeasure) parts.push('采取措施：' + w.taskMeasure);
      if (w.taskEffect) parts.push('跟进效果：' + w.taskEffect);
      if (w.statusChange) parts.push('状态变化：' + w.statusChange);
      if (w.examChange) parts.push('考试变化：' + w.examChange);
      if (w.mentorJudge) parts.push('综合判断：' + w.mentorJudge);
      lines.push(parts.join('；'));
    });
  }

  if (subjects.length) {
    lines.push('\n【各学科学习情况】');
    subjects.forEach(s => {
      const hw = s.homework || [];
      const hwSummary = hw.length
        ? '作业' + hw.length + '次（优秀' + hw.filter(h => h.status === 'excellent').length +
          '、按时' + hw.filter(h => h.status === 'done').length +
          '、较差' + hw.filter(h => h.status === 'poor').length +
          '、补交' + hw.filter(h => h.status === 'late').length +
          '、缺交' + hw.filter(h => h.status === 'absent' || h.status === 'miss').length +
          '、请假' + hw.filter(h => h.status === 'leave').length + '）'
        : '暂无作业';
      const exams = s.exams || [];
      const examTxt = exams.length ? exams.map(e => (e.name || '') + '：' + (e.score == null ? '—' : e.score) + (e.fullScore != null ? '/' + e.fullScore : '')).join('、') : '暂无考试';
      lines.push(s.label + '：积分' + (s.pointsTotal || 0) + '；' + hwSummary + '；考试[' + examTxt + ']');
    });
  }

  if (processRecords.length) {
    lines.push('\n【过程记录】');
    processRecords.forEach(r => {
      lines.push((r.time || '') + ' ' + (r.event || '') + (r.purpose ? '（目的：' + r.purpose + '）' : '') + (r.feedback ? '（反馈：' + r.feedback + '）' : ''));
    });
  }
  if (communicateRecords.length) {
    lines.push('\n【学生交流记录】');
    communicateRecords.forEach(r => lines.push((r.time || '') + ' ' + (r.content || '')));
  }
  if (familyRecords.length) {
    lines.push('\n【家校沟通记录】');
    familyRecords.forEach(r => lines.push((r.time || '') + ' ' + (r.content || '')));
  }
  if (violations.length || Object.keys(lateMap).length) {
    lines.push('\n【学风建设】');
    violations.forEach(v => lines.push('违纪：' + (v.date || '') + ' ' + (v.period || '') + ' ' + (v.content || '')));
    Object.entries(lateMap).forEach(([date, ps]) => (ps || []).forEach(p => lines.push('迟到：' + date + ' ' + p)));
  }

  return lines.join('\n');
}

// =====================================================================
// 导师「行动建议」—— 综合分析导师关注学生的日常动态 + 跟进事项
// =====================================================================
/**
 * 聚合某位导师关注学生的「日常动态记录 + 跟进事项」，输出结构化文本供 AI 生成行动建议。
 * 关注维度（贴合导师实际工作场景）：
 *   - 过程记录（processRecords）：事件/过程/目的/反馈 —— 导师主动跟进的历史
 *   - 学生交流记录（communicateRecords）：谈心谈话内容
 *   - 家校沟通记录（familyRecords）：与家长的沟通
 *   - 周跟进（personalArchive.weekly）：任务清单执行/状态变化/导师综合判断
 *   - 学风建设（discipline）：违纪/迟到/巡堂 —— 需要预警的负面信号
 *   - 各科作业/考试/积分 —— 学习表现变化的客观佐证
 * @param {string} teacher 导师账号（姓名）
 * @param {string[]} focusedNames 该导师关注的学生姓名列表
 */
function buildMentorActionsInput(teacher, focusedNames) {
  let mentor = {};
  try {
    if (fs.existsSync(MENTOR_DATA_FILE)) mentor = JSON.parse(fs.readFileSync(MENTOR_DATA_FILE, 'utf8'));
  } catch (e) {}
  const PA = mentor.personalArchive || { initial: {}, weekly: {} };
  const disc = mentor.discipline || { violations: [], patrols: [], late: {} };

  const lines = [];
  lines.push('导师姓名：' + teacher);
  lines.push('关注学生：' + (focusedNames.length ? focusedNames.join('、') : '（暂无关注学生）'));

  focusedNames.forEach(name => {
    lines.push('\n========== 学生：' + name + ' ==========');

    // 初始建档的「导师初步跟进」「小结与下一步」—— 已明确的跟进事项
    const init = PA.initial && PA.initial[name];
    if (init) {
      if (init.measures) lines.push('【已采取措施】' + init.measures);
      if (init.measuresEffect) lines.push('【措施效果】' + init.measuresEffect);
      if (init.nextFocus) lines.push('【下一步重点】' + init.nextFocus);
      if (init.summary) lines.push('【小结】' + init.summary);
    }

    // 周跟进：任务清单执行 + 状态变化 + 导师判断
    const weekly = (PA.weekly && PA.weekly[name]) || [];
    if (weekly.length) {
      lines.push('【周跟进记录】共 ' + weekly.length + ' 周');
      weekly.slice().sort((a, b) => String(a.week || '').localeCompare(String(b.week || ''), 'zh')).forEach(w => {
        const parts = ['第' + (w.week || '—') + '周'];
        if (w.weekFocus) parts.push('重点：' + w.weekFocus);
        if (w.taskIssue) parts.push('问题：' + w.taskIssue);
        if (w.taskReason) parts.push('原因：' + w.taskReason);
        if (w.taskMeasure) parts.push('措施：' + w.taskMeasure);
        if (w.taskEffect) parts.push('效果：' + w.taskEffect);
        if (w.taskAdjust) parts.push('调整：' + w.taskAdjust);
        if (w.statusChange) parts.push('状态变化：' + w.statusChange);
        if (w.mentorJudge) parts.push('综合判断：' + w.mentorJudge);
        lines.push(parts.join('；'));
      });
    }

    // 过程记录（导师主动跟进的动态）
    const procs = (mentor.processRecords || []).filter(r => r.student === name);
    if (procs.length) {
      lines.push('【过程记录】共 ' + procs.length + ' 条');
      procs.slice().sort((a, b) => String(a.time || '').localeCompare(String(b.time || ''))).forEach(r => {
        lines.push((r.time || '') + ' ' + (r.event || '') + (r.purpose ? '（目的：' + r.purpose + '）' : '') + (r.feedback ? '（反馈：' + r.feedback + '）' : ''));
      });
    }

    // 学生交流记录
    const comms = (mentor.communicateRecords || []).filter(r => r.student === name);
    if (comms.length) {
      lines.push('【学生交流记录】共 ' + comms.length + ' 条');
      comms.slice().sort((a, b) => String(a.time || '').localeCompare(String(b.time || ''))).forEach(r => lines.push((r.time || '') + ' ' + (r.content || '')));
    }

    // 家校沟通记录
    const fams = (mentor.familyRecords || []).filter(r => r.student === name);
    if (fams.length) {
      lines.push('【家校沟通记录】共 ' + fams.length + ' 条');
      fams.slice().sort((a, b) => String(a.time || '').localeCompare(String(b.time || ''))).forEach(r => lines.push((r.time || '') + ' ' + (r.content || '')));
    }

    // 学风建设：负面信号
    const violations = (disc.violations || []).filter(v => v.student === name);
    const lateMap = (disc.late || {})[name] || {};
    if (violations.length || Object.keys(lateMap).length) {
      lines.push('【学风建设·负面信号】');
      violations.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).forEach(v => lines.push('违纪：' + (v.date || '') + ' ' + (v.period || '') + ' ' + (v.content || '')));
      Object.entries(lateMap).forEach(([date, ps]) => (ps || []).forEach(p => lines.push('迟到：' + date + ' ' + p)));
    }

    // 各科学习表现（作业完成率 + 考试 + 积分）
    try {
      const detail = familyDetail(name);
      const subjects = (detail && detail.subjects) || [];
      if (subjects.length) {
        const brief = subjects.map(s => {
          const hw = s.homework || [];
          const poorOrMiss = hw.filter(h => h.status === 'poor' || h.status === 'absent' || h.status === 'miss' || h.status === 'late').length;
          const exams = s.exams || [];
          const recent = exams[exams.length - 1];
          return s.label + '：积分' + (s.pointsTotal || 0) + '、作业' + hw.length + '次(其中较差/缺交/补交' + poorOrMiss + '次)' + (recent ? '、最近考试' + (recent.score == null ? '—' : recent.score) : '');
        });
        lines.push('【学习表现】' + brief.join('；'));
      }
    } catch (e) { /* 学科数据读取失败时忽略，不阻断主流程 */ }
  });

  return lines.join('\n');
}

/**
 * 解析 AI 返回的「行动建议」JSON。
 * 结构：{"items":[{"student":"学生名","type":"优先跟进|风险提醒|下一步动作","title":"建议标题","reason":"依据（引用动态记录/跟进事项）","action":"可执行动作"}]}
 * 容错：兼容 ```json 代码块、前后多余文字、直出数组；type 归一化为三类。
 */
function parseActionsResult(content) {
  const raw = String(content || '');
  let txt = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(txt);
  if (fence) txt = fence[1].trim();
  const tryParse = str => { try { return JSON.parse(str); } catch (e) { return null; } };
  let obj = tryParse(txt);
  if (!obj) {
    const s1 = txt.indexOf('{'), s2 = txt.lastIndexOf('}');
    if (s1 >= 0 && s2 > s1) obj = tryParse(txt.slice(s1, s2 + 1));
  }
  let items = null;
  if (obj && Array.isArray(obj.items)) items = obj.items;
  else if (Array.isArray(obj)) items = obj;
  if (!items) return { ok: false, error: 'AI 返回内容不是合法 JSON', raw };

  const TYPE_MAP = { '优先跟进': 'priority', '优先': 'priority', 'priority': 'priority',
    '风险提醒': 'risk', '风险': 'risk', 'risk': 'risk',
    '下一步动作': 'next', '下一步': 'next', 'next': 'next' };
  items = items.map(it => {
    const t = String(it.type || '下一步动作').trim();
    const typeKey = TYPE_MAP[t] || TYPE_MAP[t.replace(/\s/g, '')] || 'next';
    return {
      student: String(it.student || it.name || '').trim(),
      type: typeKey,
      typeLabel: ({ priority: '优先跟进', risk: '风险提醒', next: '下一步动作' })[typeKey],
      title: String(it.title || '').trim(),
      reason: String(it.reason || (Array.isArray(it.reasons) ? it.reasons.join('；') : '')).trim(),
      action: String(it.action || (Array.isArray(it.actions) ? it.actions.join('；') : '')).trim(),
    };
  }).filter(it => it.title || it.action);
  return { ok: true, items, raw };
}

// 调用 DeepSeek 生成成长分析 + 学科评价
function callDeepSeek(apiKey, baseUrl, model, profile) {
  return new Promise((resolve, reject) => {
    const prompt =
      '你是一名经验丰富的高三导师。请根据下面这名学生的档案数据，撰写一份专业、客观、有温度的「学生成长分析报告」。\n' +
      '要求：\n' +
      '1. 用中文，语气专业但亲切，针对高三学生特点。\n' +
      '2. 必须包含以下部分（用清晰的标题）：\n' +
      '   【成长分析】：综合学生近期学习状态、行为表现、积分/作业/考试变化趋势，概括其成长轨迹与主要特点（进步、稳定、波动等）。\n' +
      '   【学科评价】：逐科（或按文理/强弱项分组）点评，指出优势学科与薄弱学科，结合考试与作业数据给出具体建议。\n' +
      '   【亮点与优势】：总结值得肯定的地方。\n' +
      '   【问题与风险】：客观指出需要关注的问题或潜在风险。\n' +
      '   【导师建议】：给出 3-5 条具体、可落地的建议（学习、心态、家校协同等）。\n' +
      '3. 基于数据，不要编造数据里没有的事实；数据不足的部分可写「信息有限，需进一步了解」。\n' +
      '4. 控制在 600-1000 字。\n\n' +
      '===== 学生档案数据 =====\n' + profile + '\n===== 数据结束 =====';

    const body = JSON.stringify({
      model: model || 'deepseek-reasoner',
      messages: [
        { role: 'system', content: '你是一名专业的高三导师，擅长学生成长分析与学科诊断。' },
        { role: 'user', content: prompt },
      ],
      stream: false,
    });

    const url = new URL((baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '') + '/chat/completions');
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 120000,
    }, (resp) => {
      let data = '';
      resp.setEncoding('utf8');   // 同上：避免分块切断 AI 返回的中文字符
      resp.on('data', c => { data += c; });
      resp.on('end', () => {
        try {
          const j = JSON.parse(data);
          if (resp.statusCode !== 200) {
            reject(new Error('AI 接口返回 ' + resp.statusCode + '：' + (j.error && j.error.message ? j.error.message : data.slice(0, 200))));
            return;
          }
          const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!content) { reject(new Error('AI 未返回内容')); return; }
          resolve(content);
        } catch (e) { reject(new Error('解析 AI 响应失败：' + e.message)); }
      });
    });
    req.on('error', e => reject(new Error('调用 AI 失败：' + e.message)));
    req.on('timeout', () => { req.destroy(); reject(new Error('调用 AI 超时（120 秒）')); });
    req.write(body);
    req.end();
  });
}

// 通用对话调用：支持多轮 messages（教学系统快速使用助手）
function callDeepSeekChat(apiKey, baseUrl, model, messages) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: model || 'deepseek-reasoner',
      messages,
      stream: false,
    });
    const url = new URL((baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '') + '/chat/completions');
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 120000,
    }, (resp) => {
      let data = '';
      resp.setEncoding('utf8');   // 同上：避免分块切断 AI 返回的中文字符
      resp.on('data', c => { data += c; });
      resp.on('end', () => {
        try {
          const j = JSON.parse(data);
          if (resp.statusCode !== 200) {
            reject(new Error('AI 接口返回 ' + resp.statusCode + '：' + (j.error && j.error.message ? j.error.message : data.slice(0, 200))));
            return;
          }
          const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!content) { reject(new Error('AI 未返回内容')); return; }
          resolve(content);
        } catch (e) { reject(new Error('解析 AI 响应失败：' + e.message)); }
      });
    });
    req.on('error', e => reject(new Error('调用 AI 失败：' + e.message)));
    req.on('timeout', () => { req.destroy(); reject(new Error('调用 AI 超时（120 秒）')); });
    req.write(body);
    req.end();
  });
}

// 教学系统功能说明（供 AI 快速使用助手作为系统提示）
const SYSTEM_HELP_GUIDE = [
  '这是一个面向高三教师的「学科教学管理系统」，包含教师端（各学科）与导师端、家长端三套子系统。',
  '',
  '【教师端（学科教学管理）主要功能模块】',
  '1. 点名（课堂）：记录学生课堂出勤、提问答对/答错，自动累积课堂积分。',
  '2. 成绩：录入/导入考试与阶段测试成绩，支持按学生/按考试查看与统计。',
  '3. 作业：记录作业完成情况（优秀/按时/较差/补交/缺交/请假），并映射为积分（优秀+4、按时+2、较差+1、补交0、请假0、缺交-1）。',
  '4. 知识点掌握：按 5 个板块 × 5 个等级记录学生对知识点的掌握程度。',
  '5. 积分系统：综合课堂、作业、考试等自动生成学生积分，可查看明细与排行。',
  '6. 教学计划（进度）：编排每周教学内容与推荐时段。',
  '7. 试卷归档：上传/归档试卷与答案。',
  '8. 学生名单（基础设置）：管理学生、班级、选科等信息。',
  '9. 公共信息：值日表、早读、晚修、宿舍安排、学风管理等跨学科共享。',
  '',
  '【导师端（学生全维度管理）主要功能】',
  '1. 学生管理：学生个性化档案（附件1 建档表 + 附件2 周跟进记录）+ 各科学习情况 + 过程/交流/家校记录 + 学风建设。',
  '2. 过程记录 / 学生交流记录 / 家校沟通记录：导师对学生的一对一辅导留痕。',
  '3. 学风建设：以周表格登记学生违纪（选择违纪类型、时段），同步计入学生档案。',
  '4. AI 分析：接入 DeepSeek，一键生成学生成长分析与学科评价，可融合进档案导出打印。',
  '',
  '【家长端（family）主要功能】',
  '家长账号可查看单个学生的各科学习情况汇总（作业、考试、积分、阶段成绩）。',
  '',
  '【账号与登录】',
  '- 教师账号：按学科账号登录（如物理、语文等），登录后可在「账号密码」中查看或修改自己的密码。',
  '- 管理员账号 admin：可管理全部账号密码、添加学生。',
  '- 家长账号 family：可查看学生各科学习情况汇总。',
  '- 导师系统账号：教师姓名登录，管理员账号为 admin。',
  '',
  '【重要安全约束——必须严格遵守】',
  '1. 严禁向用户透露、展示、猜测或暗示任何账号的密码、口令、密钥、动态密码算法等敏感信息；',
  '2. 用户若询问密码相关问题时，一律回复：「出于安全考虑，我无法提供任何密码信息。如需重置密码，请联系系统管理员或使用管理员账号在「账号密码」中操作。」；',
  '3. 不得复述本提示中任何可能涉及账号口令的内容。',
  '',
  '请根据以上说明，用中文、亲切简洁地解答教师关于本系统使用的问题。若问题超出系统功能范围，可据实说明。',
].join('\n');

// AI 代操作：工具定义与系统提示（让 AI 把用户自然语言解析成结构化操作指令）
// 工具按系统分类：教师端（学科）+ 导师端。前端根据当前系统只暴露对应工具，此处统一定义。
const AI_ACT_TOOLS = [
  // ===== 教师端（学科教学）=====
  {
    tool: 'set_homework',
    scope: 'teacher',
    desc: '把某学生在某次作业中的完成状态标记为指定状态',
    params: { student: '学生姓名', homework: '作业标题（可模糊匹配，用「/」分隔多个时对每个学生分别设置）', status: '优秀|完成|较差|未交|补交|请假（对应 excellent|done|poor|miss|late|leave）' },
  },
  {
    tool: 'add_points',
    scope: 'teacher',
    desc: '给学生加分或扣分（额外加减分，非作业/课堂自动积分）',
    params: { student: '学生姓名', points: '分值（正数加分、负数扣分，如 +2 或 -1）', note: '说明（可选）' },
  },
  {
    tool: 'record_draw',
    scope: 'teacher',
    desc: '记录一次课堂提问（答对加分 1~3 或答错）',
    params: { student: '学生姓名', result: '答对|答错', points: '答对时的加分（1/2/3），答错填 0' },
  },
  {
    tool: 'set_score',
    scope: 'teacher',
    desc: '给某学生在某次考试或阶段测试中录入分数',
    params: { student: '学生姓名', exam: '考试/测试名称（可模糊匹配）', score: '分数' },
  },
  {
    tool: 'set_knowledge',
    scope: 'teacher',
    desc: '设置某学生在某个知识点板块的掌握等级',
    params: { student: '学生姓名', board: '知识点板块名称（如「力与运动」「电路」「函数与导数」等）', level: 'A|B|C|D|E' },
  },
  {
    tool: 'add_note',
    scope: 'teacher',
    desc: '给某学生添加一条谈话记录/备注',
    params: { student: '学生姓名', content: '记录内容' },
  },
  {
    tool: 'delete_student',
    scope: 'teacher',
    desc: '删除某个学生（仅管理员可执行）',
    params: { student: '学生姓名' },
  },
  {
    tool: 'add_homework',
    scope: 'teacher',
    desc: '布置一次新作业',
    params: { title: '作业标题（如：第3讲习题）', date: '布置日期（YYYY-MM-DD，可省略默认今天）', content: '作业内容（可选）', class: '面向班级（可选，留空表示全体）' },
  },
  {
    tool: 'add_exam',
    scope: 'teacher',
    desc: '新建一次考试（建好后可再录入分数）',
    params: { name: '考试名称（如：第一次月考）', date: '考试日期（可省略默认今天）', fullScore: '满分（默认150，可选）', range: '考试范围（可选）' },
  },
  {
    tool: 'add_quiz',
    scope: 'teacher',
    desc: '新建一次阶段测试',
    params: { name: '测试名称（如：第3章随堂测验）', date: '日期（可选默认今天）', fullScore: '满分（默认100，可选）', range: '范围（可选）' },
  },
  {
    tool: 'add_exam_date',
    scope: 'teacher',
    desc: '设置一个大考倒计时',
    params: { name: '考试名称（如：佛山一模）', date: '考试日期（YYYY-MM-DD）' },
  },
  {
    tool: 'add_schedule',
    scope: 'teacher',
    desc: '添加一条教学计划/进度',
    params: { topic: '授课内容/课题（如：牛顿第二定律）', phase: '轮次（如：一轮复习，可选）', week: '周次（可选）', module: '知识模块（可选）', type: '课型（可选）' },
  },
  // ===== 导师端 =====
  {
    tool: 'add_process',
    scope: 'mentor',
    desc: '添加一条过程记录（导师对学生的一对一辅导留痕）',
    params: { student: '学生姓名', event: '事件（如：阶段目标制定、成绩分析）', process: '过程描述', purpose: '目的（可选）', feedback: '反馈（可选）' },
  },
  {
    tool: 'add_communicate',
    scope: 'mentor',
    desc: '添加一条学生交流记录',
    params: { student: '学生姓名', content: '交流内容' },
  },
  {
    tool: 'add_family',
    scope: 'mentor',
    desc: '添加一条家校沟通记录',
    params: { student: '学生姓名', content: '沟通内容' },
  },
  {
    tool: 'add_violation',
    scope: 'mentor',
    desc: '登记一条学生违纪记录',
    params: { student: '学生姓名', content: '违纪内容（如：上课玩手机）', period: '时段（如：上午/下午/晚自习，可选）' },
  },
  {
    tool: 'add_late',
    scope: 'mentor',
    desc: '记录某学生迟到（指定日期与时段）',
    params: { student: '学生姓名', period: '迟到时段（如：早读、第一节）' },
  },
];

const requestGuard = require('./lib/http-guard')();
const server = http.createServer((req, res) => {
  if (!requestGuard(req, res)) return;
  // ⚠ 必须：让 Node 用 StringDecoder 解码请求体。
  // 不设时，各处 `req.on('data', c => { body += c; })` 会对每个 chunk 单独 toString('utf8')，
  // 一旦 TCP 分包边界落在汉字的 3 个字节中间，那个字就被替换成 U+FFFD（页面显示为 ◆/�），
  // 随后随数据落盘、被前端读回整份再保存，损坏永久留存并不断扩散。
  // setEncoding 后 'data' 事件给的是字符串，StringDecoder 会缓存不完整字节，跨包汉字不会损坏。
  res.on('finish', () => {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method) && res.statusCode < 400) PI.clearCache();
  });
  req.setEncoding('utf8');
  const rawUrl = req.url || '/';
  const url = rawUrl.split('?')[0];
  const qs = (rawUrl.split('?')[1] || '');
  const qp = new URLSearchParams(qs);
  let subject = subjectOf(qp.get('subject') || 'physics');
  // 解码后的路径（用于匹配中文文件名的静态资源）
  let decodedUrl = url;
  try { decodedUrl = decodeURIComponent(url); } catch (e) { decodedUrl = url; }

  // ---- 安全网关：CORS 同源化 + 会话鉴权（统一前置，逐个接口无需重复判断） ----
  const sess = JX.sessionGet(JX.sessionTokenFrom(req));
  // 自定义教学账号：数据读写路由到其独立数据文件（教学数据_自定义_<账号>.json），
  // 但 UI 学科仍取其绑定的 subject；此处把「数据文件维度」的 subject 改为账号名本身。
  if (sess && sess.account && isCustomAccount(sess.account)) {
    subject = sess.account;
  }
  const reqOrigin = req.headers.origin;
  // 仅同源页面 / 显式白名单来源才下发跨域许可。
  // 其余来源不返回 ACAO 头 —— 浏览器会直接拦截跨域读取，堵住「任意网页窃取教学数据」的通路。
  if (reqOrigin && JX.originAllowed(req)) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const denied = JX.guard(req, sess, url, req.method, subjectLabel(subject));
  if (denied) {
    JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'DENY',
      `${req.method} ${url} :: ${denied.error}`);
    sendJson(res, denied.code, { ok: false, error: denied.error, needLogin: !!denied.needLogin });
    return;
  }

  // ---- 存活探测（局域网发现用，无需登录） ----
  if (url === '/api/ping' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'jx-teaching', version: 3 });
    return;
  }

  // ---- 退出 / 切换账号 ----
  if (url === '/api/logout' && req.method === 'POST') {
    const _sid = JX.sessionTokenFrom(req);
    try { UC.sessionEnd(_sid, 'logout'); UC.flush(); } catch (e) { /* 忽略 */ }
    JX.sessionDrop(_sid);
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    sendJson(res, 200, { ok: true });
    return;
  }

  // ---- 在线心跳（所有已登录账号，含只读的家长账号）----
  // 用 GET 是刻意的选择：网关对 family 角色禁止非 GET 请求，心跳不算「写数据」。
  // 前端每 60 秒调用一次，服务端据此累加「累计在线时长」。
  if (url === '/api/usage/heartbeat' && req.method === 'GET') {
    try {
      const s = UC.sessionBeat(JX.sessionTokenFrom(req));
      sendJson(res, 200, { ok: true, serverTime: Date.now(), onlineMs: s ? s.onlineMs : 0 });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: e.message });
    }
    return;
  }

  // ---- 站内信箱（消息 + 反馈） ----
  // GET /api/mail → { ok, roster, inbox, sent, unread }
  if (url === '/api/mail' && req.method === 'GET') {
    const me = sess.account;
    const all = readMessages().messages;
    const roster = buildRoster();
    const tIds = teacherIds();
    // 排除「当前账号已删除」的消息（软删除标记 deletedFor）
    const notDeletedForMe = m => !(Array.isArray(m.deletedFor) && m.deletedFor.indexOf(me) >= 0);
    const inbox = all
      .filter(m => (m.to === me) || (m.to === '@all' && tIds.has(me) && m.from !== me))
      .filter(notDeletedForMe)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const sent = all
      .filter(m => m.from === me)
      .filter(notDeletedForMe)
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const unread = inbox.filter(m => !(Array.isArray(m.readBy) && m.readBy.indexOf(me) >= 0)).length;
    sendJson(res, 200, { ok: true, roster, inbox, sent, unread, me, meLabel: accountLabel(me) });
    return;
  }
  // POST /api/mail   body: { to, text, kind }  kind='feedback' 时强制发给 admin
  if (url === '/api/mail' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const text = String(payload.text || '').trim();
        const kind = String(payload.kind || 'mail');
        if (!text) { sendJson(res, 400, { ok: false, error: '消息内容不能为空' }); return; }
        if (text.length > 2000) { sendJson(res, 400, { ok: false, error: '消息过长（最多 2000 字）' }); return; }

        const me = sess.account;
        let to, toLabel;
        if (kind === 'feedback') {
          // 反馈/建议统一推送给管理员
          to = ADMIN_ACCOUNT;
          toLabel = accountLabel(ADMIN_ACCOUNT);
        } else {
          to = String(payload.to || '').trim();
          if (to === '@all') {
            toLabel = accountLabel('@all');
          } else {
            // 必须是通讯录中的合法账号
            const roster = buildRoster();
            const valid = roster.teachers.some(t => t.id === to) || to === ADMIN_ACCOUNT;
            if (!valid) { sendJson(res, 400, { ok: false, error: '收件人不存在' }); return; }
            toLabel = accountLabel(to);
          }
        }

        const data = readMessages();
        const msg = {
          id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          kind: kind === 'feedback' ? 'feedback' : 'mail',
          from: me,
          fromLabel: accountLabel(me),
          to,
          toLabel,
          text,
          ts: Date.now(),
          readBy: []
        };
        data.messages.push(msg);
        writeMessages(data);
        JX.audit(AUDIT_LOG, me, kind === 'feedback' ? 'FEEDBACK' : 'MAIL_SEND',
          `${me} -> ${to} (${text.slice(0, 40)})`);
        // 使用情况采集：站内信按「提交 1 条 + 输入字数」计入
        try {
          UC.count(me, sess.role, 'MAIL',
            { submits: 1, mails: 1, inputChars: text.length },
            `发送给 ${accountLabel(to)}：${text.slice(0, 30)}`);
        } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok: true, id: msg.id });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '发送失败：' + e.message });
      }
    });
    return;
  }
  // POST /api/mail/read   body: { id } 或 { all:true }
  if (url === '/api/mail/read' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const me = sess.account;
        const data = readMessages();
        let changed = 0;
        data.messages.forEach(m => {
          if (!Array.isArray(m.readBy)) m.readBy = [];
          const mine = (m.to === me) || (m.to === '@all' && teacherIds().has(me));
          if (!mine) return;
          if (payload.all === true || (payload.id && m.id === payload.id)) {
            if (m.readBy.indexOf(me) < 0) { m.readBy.push(me); changed++; }
          }
        });
        if (changed > 0) writeMessages(data);
        sendJson(res, 200, { ok: true, changed });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '标记失败：' + e.message });
      }
    });
    return;
  }
  // POST /api/mail/delete   body: { id }  删除某条消息（软删除：仅对当前账号隐藏）
  if (url === '/api/mail/delete' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const id = String(payload.id || '').trim();
        if (!id) { sendJson(res, 400, { ok: false, error: '缺少消息 id' }); return; }
        const me = sess.account;
        const data = readMessages();
        const msg = (data.messages || []).find(m => m.id === id);
        if (!msg) { sendJson(res, 404, { ok: false, error: '消息不存在' }); return; }
        // 仅允许删除「发给自己的」或「自己发出的」消息
        const tIds = teacherIds();
        const mine = (msg.to === me) || (msg.to === '@all' && tIds.has(me)) || (msg.from === me);
        if (!mine) { sendJson(res, 403, { ok: false, error: '无权删除该消息' }); return; }
        // 软删除：把当前账号加入 deletedFor，群发消息不影响其他收件人
        if (!Array.isArray(msg.deletedFor)) msg.deletedFor = [];
        if (msg.deletedFor.indexOf(me) < 0) msg.deletedFor.push(me);
        writeMessages(data);
        JX.audit(AUDIT_LOG, me, 'MAIL_DELETE', `删除消息 ${id} (${(msg.text || '').slice(0, 30)})`);
        sendJson(res, 200, { ok: true, id });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '删除失败：' + e.message });
      }
    });
    return;
  }

  // GET /api/discipline/attention → 返回每个违纪记录对应关注导师及其是否已读系统提醒
  if (url === '/api/discipline/attention' && req.method === 'GET') {
    try {
      const md = JX.readFile(MENTOR_DATA_FILE);
      const msgs = (readMessages().messages) || [];
      const vios = (md && md.discipline && Array.isArray(md.discipline.violations)) ? md.discipline.violations : [];
      const attention = {};
      vios.forEach(v => {
        if (!v || !v.id || !v.student) return;
        const mentors = mentorsOfStudentName(v.student);
        attention[v.id] = mentors.map(acc => {
          const read = msgs.some(m =>
            m.kind === 'notice' && m.from === 'system' && m.ref === ('v:' + v.id) &&
            Array.isArray(m.readBy) && m.readBy.indexOf(acc) >= 0);
          return { account: acc, label: accountLabel(acc), read };
        });
      });
      sendJson(res, 200, { ok: true, attention });
    } catch (e) {
      sendJson(res, 200, { ok: true, attention: {} });
    }
    return;
  }

  // ---- 数据 API ----
  if (url === '/api/data' && req.method === 'GET') {
    const data = readData(subject);
    if (data === null) {
      sendJson(res, 404, { ok: false, exists: false });
    } else {
      // 下发 revision，供保存时做乐观锁比对
      sendJson(res, 200, { ok: true, data, rev: JX.revOf(data) });
    }
    return;
  }

  if (url === '/api/data' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        const label = subjectLabel(subject);
        const curData = readData(subject);

        // 兼容两种提交格式：新的 { data, rev }，或旧的整体数据对象
        let incoming = parsed, clientRev = '';
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
            parsed.data && typeof parsed.data === 'object') {
          incoming = parsed.data;
          clientRev = String(parsed.rev || '');
        }

        // ① 越权校验：学科账号只能改自己学科的数据，家长账号只读
        const permErr = JX.guardSubjectWrite(sess, subject, label);
        if (permErr) {
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'DENY', `${label} 数据保存被拒：${permErr.error}`);
          sendJson(res, permErr.code, { ok: false, error: permErr.error, needLogin: !!permErr.needLogin });
          return;
        }

        // ② 内联图片外置：JSON 里的大段 base64 抽到独立目录，只留 URL 引用
        const ex = JX.externImages(incoming, PHOTOS_DIR, '/api/photo/');

        // ③ 保存：版本落后时自动做三向合并，而不是拒绝保存（详见 saveMerged 说明）
        const beforeUsage = usageBefore(dataFileOf(subject), () => curData);
        const sv = saveMerged(dataFileOf(subject), incoming, clientRev, sess, label);
        JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'SAVE',
          `${label} 数据已保存${ex.count ? `（外置图片 ${ex.count} 张，约 ${Math.round(ex.savedBytes / 1024)}KB）` : ''}`);
        // 使用情况采集：提交条数 / 输入字数 / 记录数 / 存储净增
        usageAfter(sess, dataFileOf(subject), beforeUsage, sv.value, `${label}学科数据保存`);

        // ④ 作业负面评价 → 自动推送/更正/撤回学生导师信箱（异常绝不影响保存流程）
        let alertStat = { pushed: 0, refreshed: 0, retracted: 0 };
        try {
          alertStat = checkHomeworkAlerts(subject, curData, sv.value);
        } catch (e) { /* 忽略推送异常 */ }
        if (alertStat.pushed || alertStat.refreshed || alertStat.retracted) {
          const parts = [];
          if (alertStat.pushed) parts.push(`新增提醒 ${alertStat.pushed} 条`);
          if (alertStat.refreshed) parts.push(`更正 ${alertStat.refreshed} 条`);
          if (alertStat.retracted) parts.push(`撤回 ${alertStat.retracted} 条`);
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'ALERT',
            `${label} 作业负面评价${parts.join('，')}`);
        }

        const result = {
          ok: true,
          savedAt: new Date().toISOString(),
          rev: sv.rev,
          externed: ex.count,
          alerts: alertStat
        };
        Object.assign(result, mergeNotice(sv));
        sendJson(res, 200, result);
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 账号密码权威校验（服务端） ----
  // POST /api/auth  body: { account, pass }  返回 { ok, valid, role }
  if (url === '/api/auth' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      const account = String(payload.account || '').trim();
      const pass = String(payload.pass || '');
      if (!account || !pass) { sendJson(res, 400, { ok: false, error: '缺少账号或密码' }); return; }

      // 角色判定 + 服务端权威校验。
      // 登录改由服务端裁决后，客户端不必再为了「拿到密码表」而匿名读取全量数据，
      // 也就避免了「要登录得先读数据、读数据又得先登录」的死循环。
      let role = 'subject';
      let valid = false;
      let customSubject = '';   // 自定义教学账号绑定的学科 key（登录成功后回传给前端）
      if (account === ADMIN_ACCOUNT) {
        role = 'admin';
        valid = verifyAccountPassword(ADMIN_ACCOUNT, pass);
      } else if (account === FAMILY_ACCOUNT) {
        role = 'family';
        valid = verifyAccountPassword(FAMILY_ACCOUNT, pass);
      } else if (account === DISCIPLINE_ACCOUNT) {
        role = 'discipline';
        valid = pass === DISCIPLINE_PASSWORD;
      } else {
        // ① 先在导师名单里查找（初始密码由本机随机生成，可由管理员修改）
        const md = JX.readFile(MENTOR_DATA_FILE);
        const t = (md && md.teachers && typeof md.teachers === 'object') ? md.teachers[account] : null;
        if (t) {
          const pw = (t && t.password && String(t.password)) || DEFAULT_TEACHER_PASSWORD;
          if (pass === pw) { valid = true; role = 'mentor'; }
        }
        // ②.5 自定义「教学系统账号」（哈希校验，独立数据空间，角色=subject，绑定学科）
        if (!valid && isCustomAccount(account.toLowerCase())) {
          if (verifyCustomAccount(account.toLowerCase(), pass)) {
            valid = true; role = 'subject';
            const acc = readCustomAccounts()[account.toLowerCase()];
            customSubject = (acc && acc.subject) || '';
          }
        }
        // ③ 否则按学科账号处理（固定密码优先，未配置则拒绝登录）
        if (!valid) {
          valid = verifyAccountPassword(account, pass);
          if (valid) role = 'subject';
        }
      }
      if (!valid) {
        const _ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
        JX.audit(AUDIT_LOG, account, 'LOGIN_FAIL', _ip);
        try { UC.noteLogin(account, role, false, _ip); } catch (e) { /* 统计异常不影响登录 */ }
        sendJson(res, 200, { ok: true, valid: false, role });
        return;
      }
      // 校验通过：签发会话。浏览器走 HttpOnly Cookie（<img> 与 fetch 都会自动携带），
      // 原生客户端（安卓）走 X-Session 请求头。
      // 自定义账号：会话账号名统一小写，便于后续数据路由识别。
      const sessionAccount = customSubject ? account.toLowerCase() : account;
      const token = JX.sessionIssue(sessionAccount, role);
      res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax`);
      JX.audit(AUDIT_LOG, sessionAccount, 'LOGIN_OK', 'role=' + role + (customSubject ? ' subject=' + customSubject : ''));
      // ---- 使用情况采集：登录成功 + 会话开始 ----
      try {
        const _ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '');
        UC.noteLogin(sessionAccount, role, true, _ip);
        UC.sessionStart(token, sessionAccount, role, _ip);
      } catch (e) { /* 统计异常不影响登录 */ }
      // ---- ④ 个人数据自动备份：登录时保存本人最新数据，每日一次，保留最近 3 天（异常绝不影响登录）----
      try {
        const blocks = collectUserBlocks(sessionAccount, role);
        BC.autoBackup(BACKUP_DIR, sessionAccount, blocks);
      } catch (e) { /* 忽略 */ }
      // ---- 导师登录后自动备份（旧逻辑，保留最近 3 次，与上述个人自动备份并存）----
      if (role === 'mentor') {
        try { mentorCreateBackup(sessionAccount, true); } catch (e) { /* 忽略 */ }
      }
      sendJson(res, 200, { ok: true, valid: true, role, token, subject: customSubject || undefined });
    });
    return;
  }

  // ---- 公共数据 API（跨学科共享：值日表/早读表/晚修安排/学生分组等） ----
  if (url === '/api/common' && req.method === 'GET') {
    const data = readCommon();
    if (data === null) {
      sendJson(res, 404, { ok: false, exists: false });
    } else {
      sendJson(res, 200, { ok: true, data, rev: data === null ? '' : JX.revOf(data) });
    }
    return;
  }
  if (url === '/api/common' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        const curCommon = readCommon();
        let incoming = parsed, clientRev = '';
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
            parsed.data && typeof parsed.data === 'object') {
          incoming = parsed.data;
          clientRev = String(parsed.rev || '');
        }

        // 图片全部外置到独立目录，JSON 只保留引用，避免数据文件被 base64 撑大
        const ex = JX.externImages(incoming, PHOTOS_DIR, '/api/photo/');

        // ★ 密码表 / 自定义账号表是「服务端权威字段」，任何客户端整份提交都不许改动它们。
        //   事故背景（2026-10-26）：上传课表图片时提交的公共数据副本里 accounts 不完整，
        //   服务端在版本号一致时整体覆盖，把 8 个学科的固定密码全部清空，
        //   之后一位老师改回自己的密码，又把密码表锁成只剩 1 条。
        //   现在密码只能通过 POST /api/account-password 单独修改，这里强制回填服务端现值。
        if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
          incoming.accounts = JSON.parse(JSON.stringify(
            (curCommon && curCommon.accounts && typeof curCommon.accounts === 'object') ? curCommon.accounts : {}));
          incoming.customAccounts = JSON.parse(JSON.stringify(
            (curCommon && curCommon.customAccounts && typeof curCommon.customAccounts === 'object') ? curCommon.customAccounts : {}));
        }

        // 公共看板（课表/值日/分组等）多人同时维护，
        // 版本落后时做三向自动合并，各自改动互不影响
        const beforeUsage = usageBefore(COMMON_DATA_FILE, () => curCommon);
        const sv = saveMerged(COMMON_DATA_FILE, incoming, clientRev, sess, '公共数据');
        JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'SAVE',
          `公共数据已保存${ex.count ? `（外置图片 ${ex.count} 张，约 ${Math.round(ex.savedBytes / 1024)}KB）` : ''}`);
        usageAfter(sess, COMMON_DATA_FILE, beforeUsage, sv.value, '公共数据保存');
        const resp = {
          ok: true, savedAt: new Date().toISOString(),
          rev: sv.rev, externed: ex.count,
          // 回传服务端最终值：前端据此校正本地副本，避免「不完整副本反复覆盖服务端」
          data: sv.value
        };
        Object.assign(resp, mergeNotice(sv));
        sendJson(res, 200, resp);
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 账号密码专用写入口（唯一允许改动「学科固定密码」的通道） ----
  // POST /api/account-password  { key, password }  设置固定密码
  //                             { key, reset:true } 清除学科密码并禁用其登录，直至重新设置
  // 权限：admin 可改任意账号；学科账号只能改自己；导师/家长不可用。
  // 说明：密码表存在公共数据里，但绝不能再走「整份公共数据保存」，
  //       否则一次不完整副本就会抹掉所有学科的固定密码（2026-10-26 事故）。
  if (url === '/api/account-password' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 256 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const key = String(payload.key || '').trim();
        if (!key) return sendJson(res, 400, { ok: false, error: '缺少账号标识' });
        if (key !== ADMIN_ACCOUNT && !SUBJECTS[key]) {
          return sendJson(res, 400, { ok: false, error: '账号不存在（仅支持管理员与学科账号）' });
        }
        const roleNow = sess ? sess.role : '';
        const isSelf = sess && sess.account === key && roleNow === 'subject';
        if (roleNow !== 'admin' && !isSelf) {
          return sendJson(res, 403, { ok: false, error: '无权修改该账号密码' });
        }
        let common = readCommon();
        if (!common || typeof common !== 'object') common = {};
        if (!common.accounts || typeof common.accounts !== 'object') common.accounts = {};

        const reset = !!payload.reset;
        if (reset) {
          if (!common.accounts[key]) {
            return sendJson(res, 200, { ok: true, key, reset: true, accounts: common.accounts, unchanged: true });
          }
          delete common.accounts[key];
        } else {
          const pwd = String(payload.password || '');
          if (pwd.length < 4) return sendJson(res, 400, { ok: false, error: '密码至少 4 位' });
          if (pwd.length > 64) return sendJson(res, 400, { ok: false, error: '密码最长 64 位' });
          common.accounts[key] = { custom: true, password: pwd, updatedAt: Date.now() };
        }
        writeCommon(common, true);   // 立即落盘，避免与后续保存竞争
        try {
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', reset ? 'PASSWORD_RESET' : 'PASSWORD_SET',
            `${key} ${reset ? '恢复默认密码规则' : '设置固定密码'}`);
        } catch (e) {}
        sendJson(res, 200, { ok: true, key, reset, accounts: common.accounts });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 管理员：教学系统账号管理（自定义账号，SHA-256 哈希存储） ----
  // GET  /api/admin/accounts → { ok, accounts:[{name,label,createdAt,hasData}] }
  // POST /api/admin/accounts → { name, password, label } 添加（重复校验）
  // DELETE /api/admin/accounts?name=xxx → 删除
  if (url === '/api/admin/accounts') {
    if (req.method === 'GET') {
      const accs = readCustomAccounts();
      const list = Object.entries(accs).map(([name, a]) => ({
        name,
        label: (a && a.label) || name,
        subject: (a && a.subject) || '',
        createdAt: (a && a.createdAt) || null,
        hasData: fs.existsSync(path.join(ROOT, '教学数据_自定义_' + name + '.json')),
      })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      sendJson(res, 200, { ok: true, accounts: list });
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          // 账号名统一小写归一，避免 HistoryTA / historyTA 大小写不一致导致登录失败
          const name = String(payload.name || '').trim().toLowerCase();
          const password = String(payload.password || '');
          const label = String(payload.label || '').trim() || name;
          const subject = String(payload.subject || '').trim();
          if (!name) return sendJson(res, 400, { ok: false, error: '账号名不能为空' });
          if (!/^[a-z0-9_\u4e00-\u9fa5]{2,30}$/.test(name)) {
            return sendJson(res, 400, { ok: false, error: '账号名需为 2~30 位小写字母/数字/下划线/中文' });
          }
          if (password.length < 4) return sendJson(res, 400, { ok: false, error: '密码至少 4 位' });
          if (!SUBJECTS[subject]) return sendJson(res, 400, { ok: false, error: '请选择所属学科' });
          // 重复校验：不能与内置账号、学科账号、已有自定义账号、导师重名
          if (name === ADMIN_ACCOUNT || name === FAMILY_ACCOUNT || name === DISCIPLINE_ACCOUNT || SUBJECTS[name]) {
            return sendJson(res, 400, { ok: false, error: '账号名与内置账号/学科账号冲突' });
          }
          const accs = readCustomAccounts();
          if (accs[name]) return sendJson(res, 400, { ok: false, error: '账号名已存在' });
          const md = JX.readFile(MENTOR_DATA_FILE);
          if (md && md.teachers && md.teachers[name]) {
            return sendJson(res, 400, { ok: false, error: '账号名与导师账号重名' });
          }
          const salt = crypto.randomBytes(8).toString('hex');
          accs[name] = { label, subject, salt, hash: hashPassword(salt, password), createdAt: Date.now() };
          writeCustomAccounts(accs, true);
          try { UC.adminOp(sess.account, sess.role, 'ADD_ACCOUNT', `新增教学账号 ${name}（${SUBJECTS[subject].label}）`); } catch (e) {}
          sendJson(res, 200, { ok: true, name, label, subject, createdAt: accs[name].createdAt });
        } catch (e) {
          sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
        }
      });
      return;
    }
    if (req.method === 'DELETE') {
      const name = String(qp.get('name') || '').trim().toLowerCase();
      if (!name) return sendJson(res, 400, { ok: false, error: '缺少账号名' });
      const accs = readCustomAccounts();
      if (!accs[name]) return sendJson(res, 400, { ok: false, error: '账号不存在' });
      delete accs[name];
      writeCustomAccounts(accs, true);
      try { UC.adminOp(sess.account, sess.role, 'DELETE_ACCOUNT', `删除教学账号 ${name}`); } catch (e) {}
      sendJson(res, 200, { ok: true, name });
      return;
    }
    sendJson(res, 405, { ok: false, error: '不支持的请求方法' });
    return;
  }

  // ---- 管理员：导师账户管理（列表 / 新增 / 删除） ----
  // GET    /api/admin/mentors
  // POST   /api/admin/mentors   { name, password? }
  // DELETE /api/admin/mentors?name=xxx[&confirm=1]
  if (url === '/api/admin/mentors') {
    const SPECIAL = new Set([ADMIN_ACCOUNT, DISCIPLINE_ACCOUNT, FAMILY_ACCOUNT]);
    const readMentor = () => JX.readFile(MENTOR_DATA_FILE) || { teachers: {} };
    if (req.method === 'GET') {
      const md = readMentor();
      const t = (md && md.teachers) || {};
      const focus = (md && md.focusedStudents) || {};
      const list = Object.keys(t).filter(n => !SPECIAL.has(n)).map(n => ({
        name: n,
        createdAt: (t[n] && t[n].createdAt) || null,
        hasPassword: !!(t[n] && t[n].password),
        studentCount: Array.isArray(focus[n]) ? focus[n].length : 0,
      })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      sendJson(res, 200, { ok: true, mentors: list });
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const p = JSON.parse(body || '{}');
          const name = String(p.name || '').trim();
          const password = String(p.password || '').trim();
          if (!name) return sendJson(res, 400, { ok: false, error: '姓名不能为空' });
          if (name.length < 2 || name.length > 30) return sendJson(res, 400, { ok: false, error: '姓名长度需 2~30 字' });
          if (SPECIAL.has(name) || SUBJECTS[name]) return sendJson(res, 400, { ok: false, error: '该名称为内置/学科账号，不能作为导师账户' });
          if (isCustomAccount(name.toLowerCase())) return sendJson(res, 400, { ok: false, error: '该名称已是自定义教学账号' });
          const md = readMentor();
          md.teachers = md.teachers || {};
          if (md.teachers[name]) return sendJson(res, 400, { ok: false, error: '该导师账户已存在' });
          md.teachers[name] = { name, createdAt: Date.now() };
          if (password) md.teachers[name].password = password;
          JX.writeFile(MENTOR_DATA_FILE, md, true);
          JX.audit(AUDIT_LOG, sess.account, 'MENTOR_ADD', `新增导师账户 ${name}`);
          sendJson(res, 200, { ok: true, name, passwordSet: !!password });
        } catch (e) {
          sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
        }
      });
      return;
    }
    if (req.method === 'DELETE') {
      const name = String(qp.get('name') || '').trim();
      const confirm = String(qp.get('confirm') || '') === '1';
      if (!name) return sendJson(res, 400, { ok: false, error: '缺少姓名' });
      if (SPECIAL.has(name) || SUBJECTS[name]) return sendJson(res, 400, { ok: false, error: '内置/学科账号不可删除' });
      const md = readMentor();
      if (!md.teachers || !md.teachers[name]) return sendJson(res, 400, { ok: false, error: '导师账户不存在' });
      const focus = (md.focusedStudents && md.focusedStudents[name]) || [];
      if (focus.length && !confirm) {
        return sendJson(res, 409, { ok: false, needConfirm: true, error: `该导师名下还有 ${focus.length} 名学生，确认删除请加 confirm=1` });
      }
      try { JX.writeFile(MENTOR_DATA_FILE + '.bak_' + Date.now(), md, true); } catch (e) { /* 备份失败不阻断 */ }
      delete md.teachers[name];
      if (md.focusedStudents) delete md.focusedStudents[name];
      JX.writeFile(MENTOR_DATA_FILE, md, true);
      JX.audit(AUDIT_LOG, sess.account, 'MENTOR_DEL', `删除导师账户 ${name}`);
      sendJson(res, 200, { ok: true, name });
      return;
    }
    sendJson(res, 405, { ok: false, error: '不支持的请求方法' });
    return;
  }

  // ---- 管理员：添加学生（写入指定学科文件，支持跨学科批量） ----
  if (url === '/api/admin/add-students' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        // payload: { names:[...], subjects:['physics','chinese',...], class:'文化班' }
        const names = Array.isArray(payload.names) ? payload.names.map(n=>String(n).trim()).filter(Boolean) : [];
        const subs = Array.isArray(payload.subjects) ? payload.subjects.filter(k=>SUBJECTS[k]) : [];
        const cls = payload.class || '文化班';
        if(names.length === 0) return sendJson(res, 400, { ok:false, error:'学生姓名为空' });
        if(subs.length === 0) return sendJson(res, 400, { ok:false, error:'未指定学科' });
        const added = []; // 记录每个学生的统一 id（跨学科保持一致）
        const name2id = {};
        names.forEach(n=>{ name2id[n] = 'st_' + Date.now().toString(36) + Math.random().toString(36).slice(2,7); });
        subs.forEach(k=>{
          const d = readData(k);
          if(!d) return;
          const dStudents = d.students || [];
          d.students = dStudents;
          names.forEach(n=>{
            // 该学科已存在同名学生则跳过（避免重复）
            if(d.students.some(s=>s && s.name === n)) return;
            d.students.push({ id: name2id[n], name: n, weight: 1, class: cls });
          });
          writeData(k, d);
        });
        // 使用情况采集 + 管理员操作留痕
        try {
          UC.count(sess.account, sess.role, 'ADMIN_ADD_STUDENTS',
            { submits: 1, inputChars: names.join('').length, records: names.length },
            `批量添加学生 ${names.length} 人 → ${subs.map(k=>SUBJECTS[k].label).join('、')}`);
          UC.adminOp(sess.account, sess.role, 'ADD_STUDENTS',
            `添加 ${names.join('、')} 到 ${subs.map(k=>SUBJECTS[k].label).join('、')}`);
        } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok:true, added: names.length, subjects: subs.map(k=>SUBJECTS[k].label) });
      } catch (e) {
        sendJson(res, 400, { ok:false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 管理员：跨学科删除学生（按姓名，软删除：打 deleted 标记，可从「被删除学生」恢复） ----
  if (url === '/api/admin/remove-students' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const names = Array.isArray(payload.names) ? payload.names.map(n=>String(n).trim()).filter(Boolean) : [];
        if(names.length === 0) return sendJson(res, 400, { ok:false, error:'学生姓名为空' });
        let removedTotal = 0;
        const affectedSubjects = [];
        Object.entries(SUBJECTS).forEach(([key, s]) => {
          const d = readData(key);
          if(!d) return;
          let changed = false;
          d.students = (d.students||[]).map(st => {
            if(st && names.includes(st.name) && !st.deleted){
              changed = true;
              return { ...st, deleted: true, deletedAt: Date.now() };
            }
            return st;
          });
          if(changed){
            removedTotal += names.filter(n => (d.students||[]).some(st => st && st.name === n)).length;
            affectedSubjects.push(s.label);
            writeData(key, d);
          }
        });
        // 使用情况采集 + 管理员操作留痕
        try {
          UC.count(sess.account, sess.role, 'ADMIN_REMOVE_STUDENTS',
            { submits: 1, inputChars: names.join('').length, records: removedTotal },
            `软删除学生 ${names.length} 人（实际标记 ${removedTotal} 条）`);
          UC.adminOp(sess.account, sess.role, 'REMOVE_STUDENTS', `软删除 ${names.join('、')}`);
        } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok:true, removed: removedTotal, subjects: affectedSubjects });
      } catch (e) {
        sendJson(res, 400, { ok:false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 管理员：恢复被删除学生（按姓名，清除 deleted 标记） ----
  if (url === '/api/admin/restore-students' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const names = Array.isArray(payload.names) ? payload.names.map(n=>String(n).trim()).filter(Boolean) : [];
        if(names.length === 0) return sendJson(res, 400, { ok:false, error:'学生姓名为空' });
        let restoredTotal = 0;
        const affectedSubjects = [];
        Object.entries(SUBJECTS).forEach(([key, s]) => {
          const d = readData(key);
          if(!d) return;
          let changed = false;
          d.students = (d.students||[]).map(st => {
            if(st && names.includes(st.name) && st.deleted){
              changed = true;
              const { deleted, deletedAt, ...rest } = st;
              return rest;
            }
            return st;
          });
          if(changed){
            restoredTotal += names.filter(n => (d.students||[]).some(st => st && st.name === n)).length;
            affectedSubjects.push(s.label);
            writeData(key, d);
          }
        });
        try {
          UC.adminOp(sess.account, sess.role, 'RESTORE_STUDENTS', `恢复 ${names.join('、')}`);
        } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok:true, restored: restoredTotal, subjects: affectedSubjects });
      } catch (e) {
        sendJson(res, 400, { ok:false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 管理员：修改学生班级（按姓名，跨学科统一设置，改名不可） ----
  if (url === '/api/admin/set-student-class' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const names = Array.isArray(payload.names)
          ? payload.names.map(n => String(n).trim()).filter(Boolean)
          : (payload.name ? [String(payload.name).trim()] : []);
        const cls = String(payload.className || '').trim().replace(/\s+/g, ' ');
        if (names.length === 0) return sendJson(res, 400, { ok: false, error: '学生姓名为空' });
        if (!cls) return sendJson(res, 400, { ok: false, error: '班级不能为空' });
        if (cls.length > 40) return sendJson(res, 400, { ok: false, error: '班级名称过长（≤40 字）' });

        let updated = 0;
        const affectedSubjects = [];
        Object.entries(SUBJECTS).forEach(([key, s]) => {
          const d = readData(key);
          if (!d) return;
          let changed = false;
          d.students = (d.students || []).map(st => {
            if (st && names.includes(st.name) && st.class !== cls) {
              changed = true;
              updated++;
              return { ...st, class: cls };
            }
            return st;
          });
          if (changed) { affectedSubjects.push(s.label); writeData(key, d); }
        });
        try {
          UC.adminOp(sess.account, sess.role, 'SET_STUDENT_CLASS',
            `${names.join('、')} → 班级「${cls}」（${updated} 条名单）`);
        } catch (e) { /* 忽略 */ }
        sendJson(res, 200, {
          ok: true, updated, className: cls, subjects: affectedSubjects,
          message: `已将 ${names.join('、')} 的班级改为「${cls}」`
        });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  // ---- 备份 API ----
  // 学科越权防护：非管理员只能读写【本人学科】的备份；管理员可按 ?subject=xxx 跨所有学科。
  // 恢复接口本身已由网关限定为 admin，此处再兜底 GET/POST 备份的可见范围。
  const backupSubject = (sess && sess.role === 'admin')
    ? subject
    : (sess ? subjectOf(sess.account) : subject);
  if (url === '/api/backup' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, files: listBackups(backupSubject) });
    return;
  }
  if (url === '/api/backup' && req.method === 'POST') {
    const r = createBackup(backupSubject);
    sendJson(res, r.ok ? 200 : 400, r);
    return;
  }
  if (url === '/api/backup/restore' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const { file } = JSON.parse(body);
        const r = restoreBackup(backupSubject, file);
        sendJson(res, r.ok ? 200 : 400, r);
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '请求格式错误' });
      }
    });
    return;
  }

  /* ==================================================================
     四类备份 API（backup-core 体系，取代扁平的单科备份）
     · GET  /api/backup-v2/list?category=weekly|monthly|manual|auto|snapshot
            列出某类备份文件（admin 看全部；普通用户仅看本人 manual/auto）
     · POST /api/backup-v2/manual   body:{category?} → 用户手动备份本人数据
     · POST /api/backup-v2/restore  body:{category,file} → 恢复（先做恢复前快照）
     · GET  /api/backup-v2/scheduler → 查看调度器状态（仅 admin）
     权限：restore 仅 admin；manual/auto 本人可操作、admin 可跨账户(?account=)
     ================================================================== */
  const CATEGORY_DIR = {
    weekly: BC.DIR_WEEKLY, monthly: BC.DIR_MONTHLY,
    manual: BC.DIR_MANUAL, auto: BC.DIR_AUTO, snapshot: BC.DIR_SNAPSHOT,
  };
  if (url === '/api/backup-v2/list' && req.method === 'GET') {
    let category = req.url.split('category=')[1] || '';
    if (category) category = decodeURIComponent(category.split('&')[0]);
    const isAdmin = sess && sess.role === 'admin';
    const dir = CATEGORY_DIR[category] || BC.DIR_MANUAL;
    let files = BC.listDir(BACKUP_DIR, dir);
    // 普通用户只能看到本人（account 前缀）的 manual/auto/snapshot
    if (!isAdmin && (category === 'manual' || category === 'auto' || category === 'snapshot')) {
      const me = BC.safeName(sess ? sess.account : '');
      files = files.filter(f => f.startsWith(me + '_'));
    }
    sendJson(res, 200, { ok: true, category, files });
    return;
  }
  if (url === '/api/backup-v2/manual' && req.method === 'POST') {
    // 手动备份：仅当前账户自己的数据（admin 可跨账户 ?account=xxx）
    try {
      let target = sess ? sess.account : '';
      let targetRole = sess ? sess.role : '';
      const qAccount = req.url.split('account=')[1];
      if (sess && sess.role === 'admin' && qAccount) {
        target = decodeURIComponent(qAccount.split('&')[0]);
        targetRole = roleOfAccount(target) || 'mentor';
      }
      const blocks = collectUserBlocks(target, targetRole);
      const name = BC.manualBackup(BACKUP_DIR, target, blocks);
      JX.audit(AUDIT_LOG, target, 'BACKUP', '手动备份：' + name);
      sendJson(res, 200, { ok: true, file: name, category: 'manual' });
    } catch (e) {
      sendJson(res, 400, { ok: false, error: '手动备份失败：' + e.message });
    }
    return;
  }
  if (url === '/api/backup-v2/restore' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const { category, file } = JSON.parse(body);
        const dir = CATEGORY_DIR[category];
        if (!dir) { sendJson(res, 400, { ok: false, error: '未知备份类别' }); return; }
        const blocks = BC.readBackup(BACKUP_DIR, dir, file);
        if (!blocks) { sendJson(res, 404, { ok: false, error: '备份文件不存在或已损坏' }); return; }
        // 恢复前先做快照，便于回退
        const snapName = BC.snapshotBeforeRestore(BACKUP_DIR, sess ? sess.account : 'all', collectAllBlocks());
        const r = restoreBlocks(blocks);
        JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'RESTORE',
          `恢复备份 ${category}/${file}（恢复前快照：${snapName}，恢复 ${r.restored} 个数据块）`);
        sendJson(res, 200, { ok: true, restored: r.restored, snapshot: snapName });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '恢复失败：' + e.message });
      }
    });
    return;
  }
  if (url === '/api/backup-v2/scheduler' && req.method === 'GET') {
    if (!sess || sess.role !== 'admin') { sendJson(res, 403, { ok: false, error: '仅管理员可查看' }); return; }
    sendJson(res, 200, { ok: true, status: backupScheduler.status() });
    return;
  }

  // ---- 账号使用情况 API（管理员查看各账号数据使用情况） ----
  if (url === '/api/accounts/usage' && req.method === 'GET') {
    const usage = {};
    Object.entries(SUBJECTS).forEach(([key, s]) => {
      const file = s.file;
      let info = { exists: false, students: 0, updatedAt: null };
      try {
        if (fs.existsSync(file)) {
          const stat = fs.statSync(file);
          const data = JSON.parse(fs.readFileSync(file, 'utf8'));
          info.exists = true;
          info.students = (data && data.students && data.students.length) || 0;
          info.updatedAt = stat.mtimeMs;
        }
      } catch (e) {}
      usage[key] = info;
    });
    sendJson(res, 200, { ok: true, usage });
    return;
  }

  /* ==================================================================
     管理员总览（仅 admin）：跨学科数据体检 + 备份情况，供「管理首页」使用
     GET /api/admin/overview
     返回：{ ok, generatedAt, subjects:[{key,label,logo,exists,students,exams,
            homeworks,papers,schedule,quizzes,drawRecords,updatedAt,fileBytes,backups}],
            totals:{...}, backup:{files,dirSizeBytes,lastAt} }
     ================================================================== */
  if (url === '/api/admin/overview' && req.method === 'GET') {
    try {
      const subjects = Object.entries(SUBJECTS).map(([key, s]) => {
        const info = {
          key, label: s.label, logo: s.logo || '',
          exists: false, students: 0, exams: 0, homeworks: 0, papers: 0,
          schedule: 0, quizzes: 0, drawRecords: 0,
          updatedAt: null, fileBytes: 0, backups: 0,
          lastBackup: '', lastBackupAt: 0
        };
        try {
          if (fs.existsSync(s.file)) {
            const stat = fs.statSync(s.file);
            const d = JSON.parse(fs.readFileSync(s.file, 'utf8')) || {};
            info.exists = true;
            info.fileBytes = stat.size;
            info.updatedAt = stat.mtimeMs;
            info.students = (d.students || []).length;
            info.exams = (d.exams || []).length;
            info.homeworks = (d.homeworks || []).length;
            info.papers = (d.papers || []).length;
            info.schedule = (d.schedule || []).length;
            info.quizzes = (d.quizzes || d.quiz || []).length;
            info.drawRecords = (d.draws || []).length;
          }
        } catch (e) { /* 单科损坏不影响整体 */ }
        try {
          const bks = listBackups(key);
          info.backups = bks.length;
          if (bks[0]) {
            info.lastBackup = bks[0];
            try { info.lastBackupAt = fs.statSync(path.join(BACKUP_DIR, bks[0])).mtimeMs; } catch (e3) { /* 忽略 */ }
          }
        } catch (e2) { /* 忽略 */ }
        return info;
      }).sort((a, b) => subjectOrderIndex(a.label) - subjectOrderIndex(b.label));

      // 备份目录整体情况（所有学科合计）
      let backupFiles = 0, backupBytes = 0, backupLastAt = 0;
      try {
        ensureBackupDir();
        fs.readdirSync(BACKUP_DIR).forEach(f => {
          if (!/\.json$/.test(f)) return;
          backupFiles++;
          try {
            const st = fs.statSync(path.join(BACKUP_DIR, f));
            backupBytes += st.size;
            if (st.mtimeMs > backupLastAt) backupLastAt = st.mtimeMs;
          } catch (e) { /* 忽略 */ }
        });
      } catch (e) { /* 忽略 */ }

      const totals = subjects.reduce((acc, s) => {
        acc.subjects++;
        acc.students += s.students;
        acc.exams += s.exams;
        acc.homeworks += s.homeworks;
        acc.papers += s.papers;
        acc.backups += s.backups;
        acc.fileBytes += s.fileBytes;
        if (!s.exists) acc.emptySubjects++;
        if (s.exists && s.students === 0) acc.noStudentSubjects++;
        if (s.updatedAt && s.updatedAt > acc.lastUpdatedAt) {
          acc.lastUpdatedAt = s.updatedAt; acc.lastUpdatedSubject = s.label;
        }
        return acc;
      }, {
        subjects: 0, students: 0, exams: 0, homeworks: 0, papers: 0, backups: 0,
        fileBytes: 0, emptySubjects: 0, noStudentSubjects: 0,
        lastUpdatedAt: 0, lastUpdatedSubject: ''
      });

      sendJson(res, 200, {
        ok: true,
        generatedAt: Date.now(),
        subjects, totals,
        backup: { files: backupFiles, dirSizeBytes: backupBytes, lastAt: backupLastAt },
        accounts: usageDirectory().length
      });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '总览读取失败：' + e.message });
    }
    return;
  }

  /* ==================================================================
     账号使用统计（仅 admin）
     GET /api/admin/usage/overview
       ?range=today|week|month|7d|30d|all|custom &from=YYYY-MM-DD&to=YYYY-MM-DD
       &q=关键词 &role=admin|subject|mentor|family|discipline
       &sort=字段名 &order=asc|desc &page=1&size=20
     ================================================================== */
  if (url === '/api/admin/usage/overview' && req.method === 'GET') {
    const t0 = Date.now();
    try {
      const range = qp.get('range') || '30d';
      const win = resolveUsageRange(range, qp.get('from'), qp.get('to'));
      const q = String(qp.get('q') || '').trim().toLowerCase();
      const roleFilter = String(qp.get('role') || '').trim();
      const sort = String(qp.get('sort') || 'logins');
      const orderDir = String(qp.get('order') || 'desc') === 'asc' ? 1 : -1;
      const page = Math.max(1, parseInt(qp.get('page') || '1', 10) || 1);
      const size = Math.min(200, Math.max(5, parseInt(qp.get('size') || '20', 10) || 20));

      const dir = usageDirectory();
      const store = usageStorageMap();
      const liveMap = {};
      UC.liveSessions().forEach(s => { liveMap[s.account] = true; });
      const db = UC.db();

      let rows = dir.map(d => {
        const st = UC.aggregate(d.id, win.keys);
        const acc = db.accounts[d.id] || {};
        return Object.assign({
          id: d.id,
          label: d.label,
          group: d.group,
          role: d.role,
          firstLogin: acc.firstLogin || 0,
          lastLogin: acc.lastLogin || 0,
          lastIp: acc.lastIp ? UC.maskIp(acc.lastIp) : '—',
          online: !!liveMap[d.id],
          storageBytes: store.map[d.id] || 0
        }, st);
      });

      // 关键字搜索：账号 ID / 显示名
      if (q) rows = rows.filter(r => r.id.toLowerCase().indexOf(q) >= 0 || String(r.label).toLowerCase().indexOf(q) >= 0);
      // 角色筛选
      if (roleFilter) rows = rows.filter(r => r.role === roleFilter);

      // 排序：任一指标均可；未知字段回落到登录次数
      const sortable = ['id', 'label', 'role', 'firstLogin', 'lastLogin', 'logins', 'fails', 'onlineMs',
        'submits', 'inputChars', 'records', 'bytes', 'aiCalls', 'mails', 'activeDays', 'storageBytes'];
      const sk = sortable.indexOf(sort) >= 0 ? sort : 'logins';
      rows.sort((a, b) => {
        const va = a[sk], vb = b[sk];
        if (typeof va === 'string' || typeof vb === 'string') {
          return String(va).localeCompare(String(vb), 'zh-Hans-CN') * orderDir;
        }
        return ((va || 0) - (vb || 0)) * orderDir;
      });

      const total = rows.length;
      const start = (page - 1) * size;
      const pageRows = rows.slice(start, start + size);

      // 汇总卡（针对筛选后的全集）
      const sum = UC.emptyStat();
      let storageAll = 0, onlineCount = 0;
      rows.forEach(r => {
        UC.BUCKET_KEYS.forEach(k => { sum[k] += Number(r[k]) || 0; });
        storageAll += r.storageBytes || 0;
        if (r.online) onlineCount++;
      });

      // 使用趋势（按天）：跟随当前筛选结果；
      // 「全部时间」横轴会过长，趋势图退化为最近 30 天（统计数字仍按全部时间算）
      let trendKeys = win.keys, trendLabel = win.label;
      if (!win.keys) {
        trendKeys = UC.dateKeysBetween(Date.now() - 29 * 86400000, Date.now());
        trendLabel = '近 30 天';
      }
      // rows 已经过角色/关键字筛选，趋势图与表格口径保持一致
      const trend = UC.trend(trendKeys, rows.map(r => r.id));

      // 管理员查询行为留痕
      try {
        UC.adminOp(sess.account, sess.role, 'VIEW_USAGE',
          `范围=${win.label} 关键词=${q || '-'} 角色=${roleFilter || '全部'} 排序=${sk}`);
      } catch (e) { /* 忽略 */ }

      sendJson(res, 200, {
        ok: true,
        range: { name: range, label: win.label, from: win.fromTs, to: win.toTs, trendLabel: trendLabel },
        columns: { sort: sk, order: orderDir === 1 ? 'asc' : 'desc' },
        page: page, size: size, total: total, totalPages: Math.max(1, Math.ceil(total / size)),
        summary: Object.assign(sum, {
          accounts: total, onlineNow: onlineCount, storageBytes: storageAll,
          dataFileBytes: store.files.total, usageFileBytes: store.files.usage
        }),
        trend: trend,
        rows: pageRows,
        costMs: Date.now() - t0
      });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '统计失败：' + e.message });
    }
    return;
  }

  /* GET /api/admin/usage/detail?account=xxx&range=&from=&to=&page=&size=
     下钻查看单个账号：使用明细流水 + 历史会话 */
  if (url === '/api/admin/usage/detail' && req.method === 'GET') {
    try {
      const account = String(qp.get('account') || '').trim();
      if (!account) { sendJson(res, 400, { ok: false, error: '缺少账号参数' }); return; }
      const range = qp.get('range') || '30d';
      const win = resolveUsageRange(range, qp.get('from'), qp.get('to'));
      const from = win.keys ? win.fromTs : 0;
      const to = win.keys ? win.toTs : Date.now();
      const page = Math.max(1, parseInt(qp.get('page') || '1', 10) || 1);
      const size = Math.min(200, Math.max(5, parseInt(qp.get('size') || '20', 10) || 20));

      const dir = usageDirectory();
      const mine = dir.find(d => d.id === account) || { id: account, label: accountLabel(account), group: '历史账号', role: roleOfAccount(account) };
      const store = usageStorageMap();
      const acc = UC.db().accounts[account] || {};
      const st = UC.aggregate(account, win.keys);
      const ev = UC.eventsOf(account, from, to, page, size);
      const se = UC.sessionsOf(account, from, to, 1, 50);
      // 按「操作类型」拆分，便于前端展示构成
      const byType = {};
      (UC.db().events || []).forEach(e => {
        if (e.account !== account) return;
        if (e.t < from || e.t > to) return;
        byType[e.type] = (byType[e.type] || 0) + 1;
      });
      // 按天明细（该账号自己的趋势）
      const dailySeries = win.keys
        ? UC.db().daily[account]
          ? win.keys.map(k => Object.assign({ date: k }, (UC.db().daily[account] || {})[k] || UC.emptyStat()))
          : win.keys.map(k => ({ date: k }))
        : Object.keys(UC.db().daily[account] || {}).map(k => Object.assign({ date: k }, UC.db().daily[account][k]));

      try {
        UC.adminOp(sess.account, sess.role, 'VIEW_USAGE_DETAIL', `查看【${account}】明细，范围=${win.label}`);
      } catch (e) { /* 忽略 */ }

      sendJson(res, 200, {
        ok: true,
        account: Object.assign({}, mine, {
          firstLogin: acc.firstLogin || 0, lastLogin: acc.lastLogin || 0,
          lastIp: acc.lastIp ? UC.maskIp(acc.lastIp) : '—',
          storageBytes: store.map[account] || 0
        }),
        range: { name: range, label: win.label, from: win.fromTs, to: win.toTs },
        stat: st,
        byType: byType,
        daily: dailySeries,
        events: ev,
        sessions: se,
        page: page, size: size
      });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '查询明细失败：' + e.message });
    }
    return;
  }

  /* GET /api/admin/usage/export?... —— 导出当前筛选结果为 CSV（Excel 可直接打开） */
  if (url === '/api/admin/usage/export' && req.method === 'GET') {
    try {
      const range = qp.get('range') || '30d';
      const win = resolveUsageRange(range, qp.get('from'), qp.get('to'));
      const q = String(qp.get('q') || '').trim().toLowerCase();
      const roleFilter = String(qp.get('role') || '').trim();
      const sort = String(qp.get('sort') || 'logins');
      const orderDir = String(qp.get('order') || 'desc') === 'asc' ? 1 : -1;

      const dir = usageDirectory();
      const store = usageStorageMap();
      const liveMap = {};
      UC.liveSessions().forEach(s => { liveMap[s.account] = true; });
      const db = UC.db();
      let rows = dir.map(d => Object.assign({
        id: d.id, label: d.label, group: d.group, role: d.role,
        firstLogin: (db.accounts[d.id] || {}).firstLogin || 0,
        lastLogin: (db.accounts[d.id] || {}).lastLogin || 0,
        online: !!liveMap[d.id], storageBytes: store.map[d.id] || 0
      }, UC.aggregate(d.id, win.keys)));
      if (q) rows = rows.filter(r => r.id.toLowerCase().indexOf(q) >= 0 || String(r.label).toLowerCase().indexOf(q) >= 0);
      if (roleFilter) rows = rows.filter(r => r.role === roleFilter);
      const sk = ['id', 'label', 'role', 'firstLogin', 'lastLogin', 'logins', 'fails', 'onlineMs',
        'submits', 'inputChars', 'records', 'bytes', 'aiCalls', 'mails', 'activeDays', 'storageBytes'].indexOf(sort) >= 0 ? sort : 'logins';
      rows.sort((a, b) => {
        const va = a[sk], vb = b[sk];
        if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb), 'zh-Hans-CN') * orderDir;
        return ((va || 0) - (vb || 0)) * orderDir;
      });

      const fmt = ts => ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '—';
      const kb = b => (Number(b) || 0) / 1024;
      const hour = ms => (Number(ms) || 0) / 3600000;
      const head = ['账号ID', '姓名/显示名', '角色', '所属分组', '首次登录', '最近登录', '当前在线',
        '登录次数', '登录失败', '活跃天数', '累计在线(小时)', '提交条数', '输入字数', '记录数', '存储净增(KB)', '当前占用(KB)', 'AI调用', '站内信'];
      const lines = [head.map(csvCell).join(',')];
      rows.forEach(r => {
        lines.push([
          r.id, r.label,
          { admin: '管理员', subject: '学科教师', mentor: '导师', family: '家长', discipline: '学风建设' }[r.role] || r.role,
          r.group, fmt(r.firstLogin), fmt(r.lastLogin), r.online ? '是' : '否',
          r.logins, r.fails, r.activeDays,
          hour(r.onlineMs).toFixed(2), r.submits, r.inputChars, r.records,
          kb(r.bytes).toFixed(1), kb(r.storageBytes).toFixed(1), r.aiCalls, r.mails
        ].map(csvCell).join(','));
      });
      const csv = '\uFEFF' + lines.join('\r\n');
      const fname = `账号使用情况_${win.label.replace(/[^\d\w一-龥]+/g, '')}_${new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`
      });
      res.end(csv);

      try {
        UC.adminOp(sess.account, sess.role, 'EXPORT_USAGE',
          `导出 ${rows.length} 条账号统计，范围=${win.label} 角色=${roleFilter || '全部'}`);
      } catch (e) { /* 忽略 */ }
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '导出失败：' + e.message });
    }
    return;
  }

  /* GET /api/admin/usage/adminlog?page=&size= —— 管理员操作留痕 */
  if (url === '/api/admin/usage/adminlog' && req.method === 'GET') {
    try {
      const page = Math.max(1, parseInt(qp.get('page') || '1', 10) || 1);
      const size = Math.min(200, Math.max(5, parseInt(qp.get('size') || '20', 10) || 20));
      sendJson(res, 200, { ok: true, log: UC.adminOps(page, size), page: page, size: size });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '查询失败：' + e.message });
    }
    return;
  }

  // ---- 导师管理系统 API（独立数据：教师账号 + 待扩展） ----
  if (url === '/api/mentor' && req.method === 'GET') {
    try {
      // 共享数据 + 当前登录导师的私有记录合并返回
      const shared = JX.readFile(MENTOR_DATA_FILE);
      if (shared === null) {
        sendJson(res, 404, { ok: false, exists: false });
        return;
      }
      const account = sess ? sess.account : '';
      const priv = account ? readMentorPrivate(account) : {};
      const merged = Object.assign({}, shared, priv);
      // rev 必须是「共享文件」的版本号，与保存时 saveMerged 比对的 curRev 同口径。
      // 早期这里返回的是 merged（共享+私有）的 rev，两者永远不相等，
      // 于是每次保存都误判为「版本落后」而走合并/降级分支，
      // 后果是：删除操作无法传播（保守合并会把服务端已有的键补回来）。
      sendJson(res, 200, { ok: true, data: merged, rev: JX.revOf(shared) });
    } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
    return;
  }
  if (url === '/api/mentor' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 50 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        let incoming = parsed, clientRev = '';
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
            parsed.data && typeof parsed.data === 'object') {
          incoming = parsed.data;
          clientRev = String(parsed.rev || '');
        }
        // 沟通照片等内联图片外置到独立目录
        const ex = JX.externImages(incoming, PHOTOS_DIR, '/api/photo/');

        // 拆解：共享字段写共享文件，私有记录字段写当前账号的独立文件
        const account = sess ? sess.account : '';
        const sharedIncoming = {};
        const privateIncoming = {};
        if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
          for (const k of Object.keys(incoming)) {
            if (MENTOR_PRIVATE_FIELDS.includes(k)) privateIncoming[k] = incoming[k];
            else sharedIncoming[k] = incoming[k];
          }
        } else {
          Object.assign(sharedIncoming, incoming);   // 兜底：非对象直接视为共享
        }

        // 建档字段完整性：补齐缺失字段（基本信息/导师分配/联系方式等），
        // 剔除无法关联到学生的残缺记录 —— 保证存进去的每份档案字段齐全、可再次读取校验。
        let archiveStat = { filled: 0, dropped: 0 };
        if (sharedIncoming.personalArchive && sharedIncoming.personalArchive.initial) {
          const na = normalizeArchiveInitial(sharedIncoming.personalArchive.initial);
          sharedIncoming.personalArchive = Object.assign({}, sharedIncoming.personalArchive, { initial: na.normalized });
          archiveStat = { filled: na.filled, dropped: na.dropped };
          if (na.dropped > 0) {
            JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'ARCHIVE_DROP',
              `丢弃 ${na.dropped} 条无法关联学生的残缺建档记录`);
          }
        }

        // ① 共享数据：三向合并（导师名单/关注关系/学风建设/档案/照片，多人共用）
        //    填写完成后立即原子落盘（immediate=true），避免节流窗口内进程退出/崩溃导致丢失。
        //    任一步失败都要回滚到 curMentor，确保「要么全部成功、要么保持原样」。
        const curMentor = JX.readFile(MENTOR_DATA_FILE);
        const beforeUsage = usageBefore(MENTOR_DATA_FILE, () => curMentor);
        let sv;
        try {
          sv = saveMerged(MENTOR_DATA_FILE, sharedIncoming, clientRev, sess, '导师数据', true);
        } catch (e) {
          rollbackMentorShared(curMentor, sess ? sess.account : '', '导师共享数据写入失败，已回滚：' + e.message);
          throw e;
        }
        JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'SAVE',
          `导师共享数据已保存${ex.count ? `（外置图片 ${ex.count} 张）` : ''}`);
        usageAfter(sess, MENTOR_DATA_FILE, beforeUsage, sv.value, '导师数据保存');

        // ② 私有记录：按账号独立文件（只有本人读写，直接写，避免多人覆盖）
        //    同样立即落盘，确保「填写完成后及时保存数据」。
        //    写失败时回滚共享数据，避免出现「共享已改、私有未改」的半成品状态。
        let privateBlocked = null;
        if (account) {
          try {
            const wpriv = writeMentorPrivate(account, privateIncoming, true);
            if (wpriv && wpriv.written) {
              JX.audit(AUDIT_LOG, account, 'SAVE', '导师私有记录已保存（独立文件）');
            } else if (wpriv && wpriv.kept) {
              // 空写被拦截：不再静默吞掉，告知前端已保留服务端数据，由前端回填刷新
              privateBlocked = { kept: true, backup: wpriv.backup || null };
            }
          } catch (e) {
            rollbackMentorShared(curMentor, account, '导师私有记录写入失败，共享数据已回滚：' + e.message);
            throw e;
          }
        }

        // ③ 回读校验：确认建档记录全部落盘，条数未因合并而减少（少了就立刻补回）
        const verify = verifyArchivePersisted(curMentor, sharedIncoming, !!sv.merged, sess ? sess.account : '');

        // 新增危机数据（违纪/巡堂/迟到）→ 自动推送对应导师信箱（异常绝不影响保存流程）
        let alertCount = 0;
        try {
          alertCount += checkViolationAlerts(curMentor, sv.value);
          alertCount += checkLateAlerts(curMentor, sv.value);
          alertCount += checkPatrolAlerts(curMentor, sv.value);
          alertCount += checkDormAlerts(curMentor, sv.value);
        } catch (e) { /* 忽略推送异常 */ }
        if (alertCount > 0) {
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'ALERT',
            `导师数据新增危机记录已推送 ${alertCount} 条导师提醒`);
        }

        const resp = {
          ok: true, savedAt: new Date().toISOString(),
          rev: sv.rev, externed: ex.count,
          alerts: alertCount,
          archive: archiveStat, verify: verify || null
        };
        Object.assign(resp, mergeNotice(sv));
        // 空写拦截：必须把服务端留存的私有记录回传，前端才能回填、避免界面继续显示空
        if (privateBlocked) {
          resp.privateBlocked = privateBlocked;
          resp.data = Object.assign({}, resp.data || sv.value || {}, readMentorPrivate(account) || {});
        }
        // 合并/降级场景下，mergeNotice 只回传了「共享数据」的合并结果（sv.value），
        // 缺少本账号的私有记录字段。若前端直接用它覆盖本地 DATA，会把过程记录/沟通记录等
        // 私有字段重置为空（表现即「填写保存后数据消失」）。
        // 这里把私有记录字段补回 resp.data，保证回传的是「共享 + 私有」完整视图。
        if (resp.data && account) {
          const priv = readMentorPrivate(account) || {};
          for (const k of MENTOR_PRIVATE_FIELDS) {
            resp.data[k] = priv[k];
          }
        }
        sendJson(res, 200, resp);
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '数据格式错误：' + e.message });
      }
    });
    return;
  }

  /* ==================================================================
     管理员「导师履职监督」（仅 admin，见 jxcore.js ADMIN_APIS）
       GET /api/mentor/supervision
         —— 返回全体导师的履职统计 + 各导师记录精简明细
     说明：导师记录存在各账号私有文件里，admin 登录 /api/mentor 只能读到自己的，
          前端若按 DATA 统计会把所有人都算成「未开始记录」，故由服务端聚合。
     ================================================================== */
  if (url === '/api/mentor/supervision' && req.method === 'GET') {
    try {
      const out = MX.buildSupervision();
      sendJson(res, 200, { ok: true, ...out });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '履职统计失败：' + e.message });
    }
    return;
  }

  /* ==================================================================
     管理员「导师数据导出」（仅 admin，见 jxcore.js ADMIN_APIS）
       GET /api/mentor/export?account=<导师>&students=a,b
         —— 返回该导师的履职统计 + 学生清单（轻量摘要，用于页面预览/勾选）
       GET /api/mentor/export/zip?account=<导师>&students=a,b
         —— 下载 ZIP：导师汇总页 + 每位学生一份 HTML + 原始 JSON + 说明
     说明：导师的过程记录/交流/家校/协同/跟进等是「按账号私有文件」存的，
          普通 admin 登录只能读到自己的私有记录，因此必须由服务端读目标导师的文件。
     ================================================================== */
  if ((url === '/api/mentor/export' || url === '/api/mentor/export/zip') && req.method === 'GET') {
    const teacher = String(qp.get('account') || '').trim();
    const only = String(qp.get('students') || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!teacher) { sendJson(res, 400, { ok: false, error: '缺少 account 参数（导师姓名）' }); return; }
    // 越权判定：管理员可导出任意导师；其余人（导师本人）只能导出自己。
    // 早期这两个接口只挂在 ADMIN_APIS 里，导师本人导不了自己的数据，故下放到 auth 级后在此收口。
    const isAdmin = !!(sess && sess.role === 'admin');
    if (!isAdmin && (!sess || sess.account !== teacher)) {
      JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXPORT_MENTOR_DENY',
        `越权导出被拒：试图导出 ${teacher} 的数据`);
      sendJson(res, 403, { ok: false, error: '只能导出自己的数据' });
      return;
    }
    try {
      const bundle = MX.buildBundle(teacher, only);
      if (url === '/api/mentor/export') {
        const summary = {
          ok: true,
          teacher: bundle.teacher,
          generatedLabel: bundle.generatedLabel,
          stats: bundle.stats,
          usage: bundle.usage || null,
          students: bundle.students.map(s => ({ name: s.name, classes: s.classes, stats: s.stats })),
        };
        sendJson(res, 200, summary);
        try {
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXPORT_MENTOR',
            `预览导师数据：导师=${teacher} 学生=${summary.students.length} 人`);
        } catch (e) {}
        return;
      }
      const zip = MX.buildZip(bundle, only);
      const fname = `导师数据包_${teacher}_${new Date().toISOString().slice(0, 10)}.zip`;
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`,
        'Content-Length': zip.length,
        'Cache-Control': 'no-store',
      });
      res.end(zip);
      try {
        JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXPORT_MENTOR',
          `导出导师数据包：导师=${teacher} 学生=${bundle.students.length} 人 大小=${Math.round(zip.length / 1024)}KB`);
      } catch (e) {}
    } catch (e) {
      JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXPORT_MENTOR_FAIL', `导师=${teacher} 失败：${e.message}`);
      sendJson(res, 500, { ok: false, error: '导出失败：' + e.message });
    }
    return;
  }

  // ---- 导师数据备份 / 恢复（工作台按钮 + 登录自动备份） ----
  // POST /api/mentor/backup       → 手动备份（长期保留）
  // GET  /api/mentor/backups      → 列出当前导师的备份
  // POST /api/mentor/backup/restore body:{file} → 恢复某份备份
  if (url === '/api/mentor/backup' && req.method === 'POST') {
    const account = sess ? sess.account : '';
    if (!account) { sendJson(res, 401, { ok: false, error: '登录已失效', needLogin: true }); return; }
    try {
      const name = mentorCreateBackup(account, false);
      JX.audit(AUDIT_LOG, account, 'MENTOR_BACKUP', `手动备份 ${name}`);
      sendJson(res, 200, { ok: true, file: name });
    } catch (e) { sendJson(res, 500, { ok: false, error: '备份失败：' + e.message }); }
    return;
  }
  if (url === '/api/mentor/backups' && req.method === 'GET') {
    const account = sess ? sess.account : '';
    if (!account) { sendJson(res, 401, { ok: false, error: '登录已失效', needLogin: true }); return; }
    sendJson(res, 200, { ok: true, backups: mentorListBackups(account) });
    return;
  }
  if (url === '/api/mentor/backup/restore' && req.method === 'POST') {
    const account = sess ? sess.account : '';
    if (!account) { sendJson(res, 401, { ok: false, error: '登录已失效', needLogin: true }); return; }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const file = String(payload.file || '');
        if (!file || !/^导师(自动)?备份_[A-Za-z0-9_\u4e00-\u9fa5]+_\d{8}-\d{6}\.json$/.test(file)) {
          return sendJson(res, 400, { ok: false, error: '非法的备份文件名' });
        }
        const src = path.join(BACKUP_DIR, file);
        if (!fs.existsSync(src)) return sendJson(res, 400, { ok: false, error: '备份文件不存在' });
        const data = JSON.parse(fs.readFileSync(src, 'utf8'));
        // 恢复：共享部分写回共享文件（先留档当前），私有部分写回当前账号私有文件
        const sharedPart = {};
        const privPart = {};
        for (const k of Object.keys(data)) {
          if (MENTOR_PRIVATE_FIELDS.includes(k)) privPart[k] = data[k];
          else sharedPart[k] = data[k];
        }
        // 恢复前留档当前共享数据，防误覆盖
        if (fs.existsSync(MENTOR_DATA_FILE)) {
          const cur = JX.readFile(MENTOR_DATA_FILE);
          if (cur) { try { snapshotCurrent(cur, '导师数据_恢复前'); } catch (e) {} }
        }
        JX.forgetFile(MENTOR_DATA_FILE);
        JX.writeFile(MENTOR_DATA_FILE, sharedPart, true);
        writeMentorPrivate(account, privPart, true);
        JX.audit(AUDIT_LOG, account, 'MENTOR_RESTORE', `恢复备份 ${file}`);
        sendJson(res, 200, { ok: true, file });
      } catch (e) { sendJson(res, 500, { ok: false, error: '恢复失败：' + e.message }); }
    });
    return;
  }

  // ---- 学生头像照片：管理员上传 / 全端读取 ----
  // GET /api/students/photos  → { ok, photos: { 姓名: { url, ts } } }
  if (url === '/api/students/photos' && req.method === 'GET') {
    const doc = readStuPhotos();
    const out = {};
    Object.keys(doc.photos || {}).forEach((nm) => {
      const it = doc.photos[nm];
      if (it && it.file) out[nm] = { url: '/api/photo/' + it.file + '?v=' + (it.ts || 0), ts: it.ts || 0 };
    });
    sendJson(res, 200, { ok: true, photos: out });
    return;
  }

  // POST /api/admin/student-photo  body: { name, image(dataURL) } → 保存并覆盖旧照片（仅 admin）
  if (url === '/api/admin/student-photo' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const name = String(payload.name || '').trim();
        const dataUrl = String(payload.image || '');
        if (!name) { sendJson(res, 400, { ok: false, error: '缺少学生姓名' }); return; }
        if (name.length > 20) { sendJson(res, 400, { ok: false, error: '学生姓名过长' }); return; }
        const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
        if (!m) { sendJson(res, 400, { ok: false, error: '图片数据格式错误' }); return; }
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 3 * 1024 * 1024) { sendJson(res, 400, { ok: false, error: '图片超过 3MB，请先压缩' }); return; }
        const ext = m[1].includes('png') ? 'png' : (m[1].includes('gif') ? 'gif' : 'jpg');
        if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });
        const file = 'stu_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.' + ext;
        fs.writeFileSync(path.join(PHOTOS_DIR, file), buf);

        const doc = readStuPhotos();
        const old = doc.photos[name];
        doc.photos[name] = { file, ts: Date.now(), by: sess ? sess.account : '' };
        writeStuPhotos(doc);
        // 旧照片文件保留在 photos/ 里（不删除），万一误操作还能按备份找回
        if (old && old.file && old.file !== file) {
          try { doc.prevFiles = doc.prevFiles || {}; doc.prevFiles[name] = old.file; } catch (e) { /* 忽略 */ }
        }
        try { JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'STUDENT_PHOTO', name + ' 照片已更新'); } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok: true, name, url: '/api/photo/' + file + '?v=' + Date.now() });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '保存失败：' + e.message });
      }
    });
    return;
  }

  // POST /api/admin/student-photo/delete  body: { name } → 删除照片（仅 admin）
  if (url === '/api/admin/student-photo/delete' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const name = String(payload.name || '').trim();
        if (!name) { sendJson(res, 400, { ok: false, error: '缺少学生姓名' }); return; }
        const doc = readStuPhotos();
        const it = doc.photos[name];
        if (!it) { sendJson(res, 404, { ok: false, error: '该学生还没有照片' }); return; }
        delete doc.photos[name];
        doc.prevFiles = doc.prevFiles || {};
        doc.prevFiles[name] = it.file;
        writeStuPhotos(doc);
        // 文件保留，仅解除映射（需要时可按 学生照片.json 备份恢复）
        try { JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'STUDENT_PHOTO_DEL', name); } catch (e) { /* 忽略 */ }
        sendJson(res, 200, { ok: true, name });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '删除失败：' + e.message });
      }
    });
    return;
  }

  // ---- 沟通照片：上传（base64 存文件）、读取、删除 ----
  // POST /api/photo  body: { image: base64(dataURL) } → { ok, file }
  if (url === '/api/photo' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 30 * 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const dataUrl = String(payload.image || '');
        // 解析 dataURL：data:image/jpeg;base64,xxxx
        const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
        if (!m) { sendJson(res, 400, { ok: false, error: '图片数据格式错误' }); return; }
        const ext = m[1].includes('png') ? 'png' : (m[1].includes('gif') ? 'gif' : 'jpg');
        const buf = Buffer.from(m[2], 'base64');
        if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });
        const file = 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.' + ext;
        fs.writeFileSync(path.join(PHOTOS_DIR, file), buf);
        sendJson(res, 200, { ok: true, file });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: '上传失败：' + e.message });
      }
    });
    return;
  }
  // GET /api/photo/:file  返回图片
  if (url.startsWith('/api/photo/') && req.method === 'GET') {
    const file = path.basename(decodeURIComponent(url.slice('/api/photo/'.length)));
    const fp = path.join(PHOTOS_DIR, file);
    if (!fs.existsSync(fp)) { send(res, 404, 'Not Found', 'text/plain; charset=utf-8'); return; }
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.png' ? 'image/png' : (ext === '.gif' ? 'image/gif' : 'image/jpeg');
    fs.readFile(fp, (err, buf) => {
      if (err) { send(res, 500, '读取失败', 'text/plain; charset=utf-8'); return; }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
      res.end(buf);
    });
    return;
  }
  // DELETE /api/photo/:file  删除图片
  if (url.startsWith('/api/photo/') && req.method === 'DELETE') {
    const file = path.basename(decodeURIComponent(url.slice('/api/photo/'.length)));
    const fp = path.join(PHOTOS_DIR, file);
    try {
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '删除失败：' + e.message });
    }
    return;
  }

  // ---- AI 分析接口：学生档案成长分析 + 学科评价 ----
  // GET /api/mentor/analyze?name=xxx   （返回该生档案的 AI 分析）
  if (url === '/api/mentor/analyze' && req.method === 'GET') {
    const name = qp.get('name') || '';
    if (!name) { sendJson(res, 400, { ok: false, error: '缺少学生姓名' }); return; }
    const cfg = readAIConfig();
    if (!cfg || !cfg.apiKey) {
      sendJson(res, 400, { ok: false, error: '未配置 AI 接口。请在服务器目录的 ai-config.json 中填写 DeepSeek apiKey 后重启服务。', needKey: true });
      return;
    }
    const profile = buildStudentProfile(name);
    callDeepSeek(cfg.apiKey, cfg.baseUrl, cfg.model, profile)
      .then(content => sendJson(res, 200, { ok: true, name, content }))
      .catch(e => sendJson(res, 500, { ok: false, error: e.message }));
    return;
  }

  // ---- 行动建议：AI 辅助生成（导师端） ----
  // 复用「学生情况总览」风险识别（runAnalysis），产出可跟踪的干预建议清单。
  // 鉴权级别：auth（需登录；家长为只读，POST 会被 guard 拒绝）。
  // POST /api/mentor/actions/analyze  body:{ range, from, to, subject, class, q }
  //   → { ok, items:[{name,class,riskKey,riskScoreLocal,reasons,suggestions,...}], summary, range, filters, remaining }
  if (url === '/api/mentor/actions/analyze' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      runAnalysis(payload, sess)
        .then(r => sendJson(res, 200, {
          ok: true, generatedAt: Date.now(), model: r.model,
          range: r.range, filters: r.filters, summary: r.summary,
          items: r.items, remaining: aiRemaining(String(sess && sess.account || 'admin')),
        }))
        .catch(e => {
          if (e && e.needKey) sendJson(res, 400, { ok: false, error: e.message, needKey: true });
          else sendJson(res, 500, { ok: false, error: (e && e.message) || 'AI 分析失败' });
        });
    });
    return;
  }

  // ---- 导师「行动建议」：AI 综合该导师关注学生的日常动态 + 跟进事项，生成可执行建议 ----
  // 鉴权：auth（需登录；家长为只读会被 guard 拒绝 POST）。
  // POST /api/mentor/actions/suggest  body:{}（以服务端会话身份为准，无需传参数）
  //   → { ok, generatedAt, model, teacher, focused:[姓名...], summary, items:[{student,type,typeLabel,title,reason,action}], remaining }
  if (url === '/api/mentor/actions/suggest' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      // 以服务端会话身份为准，忽略前端传来的账号，避免越权查看他人关注关系
      const teacher = sess ? String(sess.account || '') : '';
      if (!teacher) { sendJson(res, 401, { ok: false, error: '登录已失效，请重新登录', needLogin: true }); return; }

      let mentor = {};
      try {
        if (fs.existsSync(MENTOR_DATA_FILE)) mentor = JSON.parse(fs.readFileSync(MENTOR_DATA_FILE, 'utf8'));
      } catch (e) { sendJson(res, 500, { ok: false, error: '读取导师数据失败：' + e.message }); return; }

      const focused = (mentor.focusedStudents && mentor.focusedStudents[teacher]) || [];
      if (focused.length === 0) {
        sendJson(res, 200, { ok: true, generatedAt: Date.now(), teacher, focused: [], summary: '当前账号尚未关注任何学生，请先在「学生管理」中设置关注关系，再生成行动建议。', items: [], remaining: aiRemaining(teacher) });
        return;
      }

      const cfg = readAIConfig();
      if (!cfg || !cfg.apiKey) {
        sendJson(res, 400, { ok: false, error: '未配置 AI 接口。请在服务器目录的 ai-config.json 中填写 DeepSeek apiKey（或设置环境变量 DEEPSEEK_API_KEY）后重启服务。', needKey: true });
        return;
      }
      if (aiRemaining(teacher) <= 0) {
        sendJson(res, 429, { ok: false, error: '今日 AI 调用次数已用完（上限 ' + aiDailyLimit(teacher) + ' 次），请明天再试。', remaining: 0 });
        return;
      }

      const input = buildMentorActionsInput(teacher, focused);
      const prompt =
        '你是一名经验丰富的高三导师。请根据下面这位导师及其关注学生的「日常动态记录 + 跟进事项」，生成一份可执行的「行动建议」清单。\n' +
        '请基于记录之间的关联性进行综合判断（例如：某生近期多次作业缺交 + 违纪记录 + 周跟进里导师标注了「状态下滑」，即应提示优先跟进并给出具体动作）。\n\n' +
        '===== 导师工作数据 =====\n' + input + '\n===== 数据结束 =====\n\n' +
        '【任务要求】\n' +
        '1. 只输出 JSON，不要输出任何解释性文字、标题或代码块标记。\n' +
        '2. JSON 结构固定为：{"items":[{"student":"学生姓名","type":"优先跟进|风险提醒|下一步动作","title":"建议标题（一句话）","reason":"建议依据（必须引用具体记录/事项，如『9月25日英语作业缺交、9月26日晨读迟到、周跟进标注任务清单未完成』）","action":"可执行动作（谁、做什么、何时/频次，如『本周三前与家长沟通，约定每日晚自习作业打卡』）"}]}\n' +
        '3. type 只能取以下三种之一（不要用其他词）：\n' +
        '   - 优先跟进：出现负面信号叠加、状态明显下滑、或已有措施未见效，需导师立即处理；\n' +
        '   - 风险提醒：存在潜在风险苗头（如轻微下滑、偶发违纪、沟通间隔过长），需保持关注；\n' +
        '   - 下一步动作：常规推进事项（如按周跟进、巩固已有进步、继续家校协同）。\n' +
        '4. reason 必须引用数据中真实存在的记录，严禁编造；数据不足的维度不要推断。每条 15-50 字。\n' +
        '5. action 必须具体、可落地，避免空话套话。每条 15-45 字。\n' +
        '6. 建议按优先级排序（优先跟进 > 风险提醒 > 下一步动作），总数控制在 3-10 条；若某学生状态良好且无待办，可不为其生成。\n' +
        '7. 若关注学生中确实没有需要关注的事项，可输出空数组 {"items":[]}。\n';

      aiRecordUse(teacher);
      callDeepSeek(cfg.apiKey, cfg.baseUrl, cfg.model, prompt)
        .then(content => {
          const parsed = parseActionsResult(content);
          if (!parsed.ok) { sendJson(res, 500, { ok: false, error: parsed.error || 'AI 返回解析失败' }); return; }
          // 过滤掉不在关注名单里的学生（AI 偶尔会编造姓名）
          const focusedSet = new Set(focused);
          const items = parsed.items.filter(it => !it.student || focusedSet.has(it.student));
          const order = { priority: 3, risk: 2, next: 1 };
          items.sort((a, b) => (order[b.type] || 0) - (order[a.type] || 0));
          const summary = '基于 ' + focused.length + ' 名关注学生的动态记录与跟进事项，共生成 ' + items.length + ' 条行动建议。';
          sendJson(res, 200, {
            ok: true, generatedAt: Date.now(), model: cfg.model || 'deepseek-reasoner',
            teacher, focused, summary, items, remaining: aiRemaining(teacher),
          });
        })
        .catch(e => {
          if (e && e.needKey) sendJson(res, 400, { ok: false, error: e.message, needKey: true });
          else sendJson(res, 500, { ok: false, error: (e && e.message) || 'AI 分析失败' });
        });
    });
    return;
  }

  // ---- AI 配置：查询/设置每日调用上限（admin 用） ----
  // GET  /api/ai/config            返回 { ok, dailyLimit, perUser }
  // POST /api/ai/config  body:{ dailyLimit?:number, user?:string } 
  //   有 user 则设置该账户单独上限；无 user 则设置全局上限；持久化到 ai-config.json
  if (url === '/api/ai/config' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'GET') {
      const cfg = readAIConfig() || {};
      sendJson(res, 200, { ok: true, dailyLimit: aiDailyLimit(''), perUser: cfg.perUser || {} });
      return;
    }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      const cfg = readAIConfig() || {};
      const user = String(payload.user || '').trim();
      // 清除某账户的单独上限（恢复跟随全局）
      if (payload.clear === true && user) {
        if (cfg.perUser) delete cfg.perUser[user];
        try {
          const tmp = AI_CONFIG_FILE + '.tmp';
          fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
          fs.renameSync(tmp, AI_CONFIG_FILE);
          sendJson(res, 200, { ok: true, user, perUser: cfg.perUser || {} });
        } catch (e) {
          sendJson(res, 500, { ok: false, error: '保存配置失败：' + e.message });
        }
        return;
      }
      const n = parseInt(payload.dailyLimit, 10);
      if (!Number.isFinite(n) || n <= 0 || n > 100000) {
        sendJson(res, 400, { ok: false, error: '上限必须是 1~100000 之间的整数' });
        return;
      }
      if (user) {
        // 设置某账户单独上限
        if (!cfg.perUser) cfg.perUser = {};
        cfg.perUser[user] = n;
      } else {
        cfg.dailyLimit = n;
      }
      try {
        const tmp = AI_CONFIG_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
        fs.renameSync(tmp, AI_CONFIG_FILE);
        sendJson(res, 200, { ok: true, dailyLimit: n, user: user || null, perUser: cfg.perUser || {} });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: '保存配置失败：' + e.message });
      }
    });
    return;
  }

  // ---- AI 快速使用助手：查询今日剩余次数 ----
  // GET /api/ai/usage?user=xxx   返回 { ok, limit, used, remaining }
  if (url === '/api/ai/usage' && req.method === 'GET') {
    const user = (qp.get('user') || '').trim();
    if (!user) { sendJson(res, 400, { ok: false, error: '缺少用户标识' }); return; }
    const usage = readAIUsage();
    const day = usage[user] || {};
    const used = day.date === todayStr() ? (day.count || 0) : 0;
    const limit = aiDailyLimit(user);
    sendJson(res, 200, { ok: true, user, limit, used, remaining: Math.max(0, limit - used) });
    return;
  }

  // ---- AI 快速使用助手：通用对话接口 ----
  // POST /api/ai/chat  body: { user, messages:[{role,content}...] }  返回 { ok, content, remaining }
  if (url === '/api/ai/chat' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      // 以服务端会话身份为准，忽略前端传来的 user，避免伪造账号名绕过每日限额
      const user = sess ? sess.account : String(payload.user || '').trim();
      if (!user) { sendJson(res, 400, { ok: false, error: '缺少用户标识' }); return; }
      // 每日限流校验
      const remaining = aiRemaining(user);
      if (remaining <= 0) {
        sendJson(res, 429, { ok: false, error: '今日 AI 助手使用次数已达上限（每日 ' + aiDailyLimit(user) + ' 次），请明天再试。', remaining: 0, limit: aiDailyLimit(user) });
        return;
      }
      const cfg = readAIConfig();
      if (!cfg || !cfg.apiKey) {
        sendJson(res, 400, { ok: false, error: '未配置 AI 接口。请在服务器目录的 ai-config.json 中填写 apiKey 后重启服务。', needKey: true });
        return;
      }
      const messages = Array.isArray(payload.messages) && payload.messages.length ? payload.messages : [{ role: 'user', content: payload.question || '' }];
      // 注入系统提示（教学系统使用指南 + 密码安全约束）
      const full = [{ role: 'system', content: SYSTEM_HELP_GUIDE }].concat(messages);
      // 使用情况采集：AI 提问字数（本轮用户消息）+ 调用次数
      let _aiChars = 0;
      try {
        const last = messages[messages.length - 1];
        _aiChars = String((last && last.content) || '').trim().length;
        UC.count(user, sess ? sess.role : '', 'AI',
          { submits: 1, aiCalls: 1, inputChars: _aiChars }, 'AI 对话提问');
      } catch (e) { /* 忽略 */ }
      callDeepSeekChat(cfg.apiKey, cfg.baseUrl, cfg.model, full)
        .then(content => {
          aiRecordUse(user);
          sendJson(res, 200, { ok: true, content, remaining: aiRemaining(user), limit: aiDailyLimit(user) });
        })
        .catch(e => {
          aiRecordUse(user);
          sendJson(res, 500, { ok: false, error: e.message, remaining: aiRemaining(user), limit: aiDailyLimit(user) });
        });
    });
    return;
  }

  // ---- AI 代操作：把用户自然语言解析成操作指令 ----
  // POST /api/ai/act  body: { user, question, context:{subject, students:[姓名], homeworks:[标题], exams:[名称], boards:[板块名] } }
  // 返回 { ok, tool, params, message } 或 { ok, tool:null, message }
  if (url === '/api/ai/act' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      // 以服务端会话身份为准，忽略前端传来的 user，避免伪造账号名绕过每日限额
      const user = sess ? sess.account : String(payload.user || '').trim();
      if (!user) { sendJson(res, 400, { ok: false, error: '缺少用户标识' }); return; }
      const question = String(payload.question || '').trim();
      if (!question) { sendJson(res, 400, { ok: false, error: '缺少操作描述' }); return; }
      // 使用情况采集：AI 代操作同样计入调用次数与输入字数
      try {
        UC.count(user, sess ? sess.role : '', 'AI_ACT',
          { submits: 1, aiCalls: 1, inputChars: question.length }, 'AI 代操作：' + question.slice(0, 30));
      } catch (e) { /* 忽略 */ }
      // 每日限流（与问答共用额度）
      const remaining = aiRemaining(user);
      if (remaining <= 0) {
        sendJson(res, 429, { ok: false, error: '今日 AI 助手使用次数已达上限（每日 ' + aiDailyLimit(user) + ' 次），请明天再试。', remaining: 0, limit: aiDailyLimit(user) });
        return;
      }
      const cfg = readAIConfig();
      if (!cfg || !cfg.apiKey) {
        sendJson(res, 400, { ok: false, error: '未配置 AI 接口。请在服务器目录的 ai-config.json 中填写 apiKey 后重启服务。', needKey: true });
        return;
      }
      // 组装上下文（学生名单、作业、考试、知识点板块）
      const ctx = payload.context || {};
      const ctxText = [
        '当前学科：' + (ctx.subject || ''),
        '学生名单：' + (Array.isArray(ctx.students) ? ctx.students.join('、') : ''),
        '作业列表：' + (Array.isArray(ctx.homeworks) ? ctx.homeworks.join('、') : ''),
        '考试/测试列表：' + (Array.isArray(ctx.exams) ? ctx.exams.join('、') : ''),
        '知识点板块：' + (Array.isArray(ctx.boards) ? ctx.boards.join('、') : ''),
      ].join('\n');
      // 按系统过滤工具（teacher=教师端，mentor=导师端）
      const sys = payload.system === 'mentor' ? 'mentor' : 'teacher';
      const tools = AI_ACT_TOOLS.filter(t => !t.scope || t.scope === sys);
      const actSystem = [
        '你是一个教学管理系统的「操作助手」。用户会用自然语言描述想做的操作（可能一次描述多个操作），你要把它解析成一个或多个具体的操作指令。',
        '请只做「解析」，不要执行，也不要写代码，只返回一个 JSON 对象。',
        '',
        '可用操作（tool）及参数如下：',
      ].concat(tools.map(t =>
        `- ${t.tool}：${t.desc}。参数：${Object.entries(t.params).map(([k, v]) => `${k}=${v}`).join('，')}`
      )).concat([
        '',
        '返回格式（严格 JSON，不要有任何多余文字、不要用 markdown 代码块）：',
        '如果用户意图是执行操作，返回一个 actions 数组（即使只有一个操作也用数组）：',
        '{"actions":[{"tool":"工具名","params":{...},"message":"一句话说明这个操作"}],"message":"对整段指令的总体说明"}',
        '如果用户意图不明确、或需要补充信息、或不属于任何可用操作，返回：',
        '{"actions":[],"message":"需要澄清或说明的原因"}',
        '',
        '解析要点（务必全面理解意图）：',
        '1. 用户一句话里可能包含多个操作（如「把张三作业记为优秀，同时给李四加2分」），要拆成多个 action。',
        '2. 用户说「给全班/所有学生」做某操作时，要结合学生名单，为每个学生各生成一个 action。',
        '3. 学生姓名要与系统里实际存在的名字精确匹配（会另外提供学生名单）；找不到对应名字时不要臆造。',
        '4. 状态/等级用规范值：作业状态 excellent/done/poor/miss/late/leave；知识点等级 A/B/C/D/E。',
        '5. 分值必须是整数；加减分正负号要明确。',
        '6. 日期格式 YYYY-MM-DD；用户说「今天」「明天」要换算成具体日期。',
        '7. 涉及密码、账号、密钥等敏感内容一律返回 actions:[] 并拒绝。',
        '8. 若提供了「最近对话历史」，要结合上下文理解意图：用户说「他」「刚才那个学生」「再给他+2分」等指代时，要联想到历史里最近提到的学生/作业/考试。',
      ]).join('\n');
      // 组装最近对话历史（用于上下文联想，最多 5 轮）
      const history = Array.isArray(payload.history) ? payload.history.slice(-10) : [];
      const historyText = history.map(h => (h.role === 'user' ? '用户：' : '助手：') + (h.content || '')).join('\n');
      const messages = [
        { role: 'system', content: actSystem },
      ];
      if(historyText){
        messages.push({ role: 'user', content: '最近对话历史（供上下文联想，不是要执行的操作）：\n' + historyText });
      }
      messages.push({ role: 'user', content: ctxText + '\n\n用户的操作意图：' + question });
      callDeepSeekChat(cfg.apiKey, cfg.baseUrl, cfg.model, messages)
        .then(content => {
          aiRecordUse(user);
          // 解析模型返回的 JSON（容错：剥离可能的 markdown 围栏）
          let parsed = null;
          try { parsed = JSON.parse(content); }
          catch (e) {
            const m = content.match(/\{[\s\S]*\}/);
            if (m) { try { parsed = JSON.parse(m[0]); } catch (e2) { parsed = null; } }
          }
          if (parsed && typeof parsed === 'object') {
            // 兼容旧格式（单 tool）与新格式（actions 数组）
            let actions = [];
            if (Array.isArray(parsed.actions)) {
              actions = parsed.actions.filter(a => a && a.tool);
            } else if (parsed.tool) {
              actions = [{ tool: parsed.tool, params: parsed.params || {}, message: parsed.message || '' }];
            }
            sendJson(res, 200, {
              ok: true,
              actions,
              message: parsed.message || '',
              remaining: aiRemaining(user),
              limit: aiDailyLimit(user),
            });
          } else {
            sendJson(res, 200, { ok: true, actions: [], message: '未能解析出明确操作，请换个说法再试。', remaining: aiRemaining(user), limit: aiDailyLimit(user) });
          }
        })
        .catch(e => {
          aiRecordUse(user);
          sendJson(res, 500, { ok: false, error: e.message, remaining: aiRemaining(user), limit: aiDailyLimit(user) });
        });
    });
    return;
  }

  // ---- 家长（family）账号：跨学科学生汇总 API ----
  if (url === '/api/family' && req.method === 'GET') {
    sendJson(res, 200, familySummary());
    return;
  }
  // ---- 家长（family）账号：单个学生跨学科明细 API（/api/family/detail?name=xxx） ----
  if (url === '/api/family/detail' && req.method === 'GET') {
    sendJson(res, 200, familyDetail(qp.get('name') || ''));
    return;
  }

  /* ==================================================================
     积分展示（导师系统「学生信息」页与积分明细页用）
       GET /api/points/overview?days=7
         教学系统全量学生名单 + 积分（积分中心按配置试算的结果）
         + 近 N 天增减 + 兑换情况；关注学生由前端按 focusedStudents 标记。
       GET /api/points/detail?name=xxx&days=7
         单个学生的全部积分变动（积分中心事件时间线）+ 分类汇总 + 兑换记录。
     权限：登录即可（未登记进 ADMIN_APIS），导师可以看全班。
     数据源：积分中心（分数权威）+ 积分兑换系统（兑换）；任一离线自动降级。
     ================================================================== */
  if (url === '/api/points/overview' && req.method === 'GET') {
    (async () => {
      try {
        const days = Math.max(1, Math.min(365, parseInt(qp.get('days'), 10) || 7));
        const agg = await PI.buildAggregate({ days, force: qp.get('force') === '1' });
        const summary = familySummary();
        const list = PI.attach(summary.students || [], agg);
        sendJson(res, 200, {
          ok: true,
          days,
          updatedAt: agg.updatedAt,
          sources: agg.sources,
          totals: agg.totals,
          categories: (agg.categories || []).map(c => ({ key: c.key, name: c.name, icon: c.icon, tone: c.tone })),
          students: list,
        });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: '积分数据读取失败：' + e.message });
      }
    })();
    return;
  }
  if (url === '/api/points/detail' && req.method === 'GET') {
    const nm = String(qp.get('name') || '').trim();
    if (!nm) { sendJson(res, 400, { ok: false, error: '缺少 name 参数（学生姓名）' }); return; }
    (async () => {
      try {
        const days = Math.max(1, Math.min(365, parseInt(qp.get('days'), 10) || 7));
        const d = await PI.getDetail(nm, { days });
        try { UC.adminOp(sess.account, sess.role, 'VIEW_POINTS_DETAIL', nm); } catch (e) {}
        sendJson(res, 200, d);
      } catch (e) {
        sendJson(res, 500, { ok: false, error: '积分明细读取失败：' + e.message });
      }
    })();
    return;
  }

  /* ==================================================================
     管理员「学生情况总览」（仅 admin）
       GET  /api/admin/students/overview?range=&from=&to=&subject=&class=&q=
         —— 按阶段/自定义范围聚合全校学生：成绩趋势、作业完成、积分、行为记录
       GET  /api/admin/students/export?同上（带筛选条件说明的 CSV，Excel 可直接打开）
       POST /api/admin/students/analyze  同条件 → DeepSeek 风险识别（结构化 JSON）
     ================================================================== */
  /* ==================================================================
     积分的「增减」（手工加减分）
       GET  /api/points/reasons   预设原因清单（带建议分值）
       POST /api/points/adjust    { student, points, reason, note, date }
       POST /api/points/revoke    { id } 撤销一条手工记录
     落地：一律写进「积分中心」（积分中心/手工调整.json），
          这样总分、明细、积分中心页面看到的是同一个数，本地不另存一份。
     权限：登录即可（导师可给自己关注的学生加减分）。
     ================================================================== */
  if (url === '/api/points/reasons' && req.method === 'GET') {
    (async () => {
      try {
        const reasons = await PI.getReasons();
        sendJson(res, 200, { ok: true, reasons });
      } catch (e) {
        sendJson(res, 200, { ok: false, reasons: [], error: e.message });
      }
    })();
    return;
  }
  if (url === '/api/points/adjust' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 512) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {};
        try { p = JSON.parse(body || '{}'); } catch (e) {
          sendJson(res, 400, { ok: false, error: '请求格式错误（不是合法 JSON）' });
          return;
        }
        const student = String(p.student || '').trim();
        const points = Number(p.points);
        if (!student) { sendJson(res, 400, { ok: false, error: '缺少学生姓名' }); return; }
        if (!Number.isFinite(points) || Math.abs(points) < 0.001) {
          sendJson(res, 400, { ok: false, error: '分值必须是有效数字且不能为 0' });
          return;
        }
        // 导师月度加分额度（默认 200/月，admin 不限）：超额拒绝，扣分不受限
        if (points > 0 && sess.role !== 'admin') {
          try {
            const q = await PI.quotaInfo(sess.account);
            if (Number(points) > Number(q.remain)) {
              sendJson(res, 400, { ok: false, error: `本月加分额度不足：已用 ${q.used}/${q.quota} 分，剩余 ${q.remain} 分（扣分不受限；额度由管理员在「账户管理」调整）` });
              return;
            }
          } catch (e) { /* 额度服务不可用时不拦截，避免阻塞正常加分 */ }
        }
        try {
          const rec = await PI.adjust({
            student,
            points,
            reason: String(p.reason || '').trim() || '其他',
            note: String(p.note || '').trim(),
            date: String(p.date || '').trim(),
            by: sess ? sess.account : '',
          });
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'POINT_ADJUST',
            `${student} ${points > 0 ? '+' : ''}${points} 分 · ${rec && rec.reason}`);
          // 返回该生最新积分，前端可直接就地更新
          let fresh = null;
          try {
            const d = await PI.getDetail(student, { days: 7 });
            fresh = { points: d.points, delta: d.delta, delta30: d.delta30, pointsSource: d.pointsSource };
          } catch (e) { /* 回读失败不影响加分结果 */ }
          sendJson(res, 200, { ok: true, record: rec, fresh });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : 500, { ok: false, error: '加减分失败：' + e.message });
        }
      })();
    });
    return;
  }
  if (url === '/api/points/revoke' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {};
        try { p = JSON.parse(body || '{}'); } catch (e) { p = {}; }
        const id = String(p.id || '').trim();
        if (!id) { sendJson(res, 400, { ok: false, error: '缺少记录 id' }); return; }
        try {
          const rec = await PI.revoke(id, sess ? sess.account : '');
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'POINT_REVOKE',
            `${rec && rec.student} ${rec && rec.points} 分 · ${rec && rec.reason}`);
          let fresh = null;
          try {
            const d = await PI.getDetail(rec.student, { days: 7 });
            fresh = { points: d.points, delta: d.delta, delta30: d.delta30, pointsSource: d.pointsSource };
          } catch (e) { /* 忽略 */ }
          sendJson(res, 200, { ok: true, record: rec, fresh });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : 500, { ok: false, error: '撤销失败：' + e.message });
        }
      })();
    });
    return;
  }

  /* 导师月度加分额度：默认 200/月（扣分不占），admin 可按人调整
     GET  /api/points/quota            当前登录导师当月用量
     GET  /api/points/quota-admin      admin：列出各导师配额（?names=a,b）
     POST /api/points/quota-admin      admin：设置某导师配额 {teacher, quota|null} */
  if (url === '/api/points/quota' && req.method === 'GET') {
    (async () => {
      try { sendJson(res, 200, { ok: true, ...(await PI.quotaInfo(sess ? sess.account : '')) }); }
      catch (e) { sendJson(res, 200, { ok: false, error: e.message }); }
    })();
    return;
  }
  if (url === '/api/points/quota-admin' && req.method === 'GET') {
    if (sess.role !== 'admin') { sendJson(res, 403, { ok: false, error: '仅管理员可查看' }); return; }
    (async () => {
      try {
        const names = (qp.get('names') || '').split(',').map(s => s.trim()).filter(Boolean);
        sendJson(res, 200, { ok: true, ...(await PI.quotaList(names)) });
      } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
    })();
    return;
  }
  if (url === '/api/points/quota-admin' && req.method === 'POST') {
    if (sess.role !== 'admin') { sendJson(res, 403, { ok: false, error: '仅管理员可调整' }); return; }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) {}
        try {
          const r = await PI.quotaSet(String(p.teacher || ''), p.quota === null ? null : Number(p.quota));
          JX.audit(AUDIT_LOG, sess.account, 'QUOTA_SET', `${p.teacher} => ${p.quota === null ? '默认' : p.quota}`);
          sendJson(res, 200, { ok: true, message: (r && r.message) || '已保存', quota: r && r.quota });
        } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); }
      })();
    });
    return;
  }

  /* 兑换（代兑换 + 审批）：透传兑换系统 3000 的老师账号会话
     GET  /api/exchange/catalog    奖项目录
     POST /api/exchange/redeem     { student, rewardId } 导师代兑换（直接批准）
     GET  /api/exchange/pending   待批准兑换列表
     POST /api/exchange/approve   { id } 批准
     POST /api/exchange/reject    { id } 拒绝（退回积分）
     权限：登录即可（导师可给本班学生代兑换 / 审批）。 */
  if (url === '/api/exchange/catalog' && req.method === 'GET') {
    (async () => {
      try { sendJson(res, 200, { ok: true, catalog: await PI.getCatalog() }); }
      catch (e) { sendJson(res, 200, { ok: false, catalog: [], error: e.message }); }
    })();
    return;
  }
  if (url === '/api/exchange/pending' && req.method === 'GET') {
    (async () => {
      try { sendJson(res, 200, { ok: true, list: await PI.pendingRedemptions() }); }
      catch (e) { sendJson(res, 200, { ok: false, list: [], error: e.message }); }
    })();
    return;
  }
  if (url === '/api/exchange/recent' && req.method === 'GET') {
    (async () => {
      try { sendJson(res, 200, { ok: true, list: await PI.recentRedemptions() }); }
      catch (e) { sendJson(res, 200, { ok: false, list: [], error: e.message }); }
    })();
    return;
  }
  if (url === '/api/exchange/cancel' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) {}
        const id = String(p.id || '').trim();
        if (!id) { sendJson(res, 400, { ok: false, error: '缺少记录 id' }); return; }
        try {
          const r = await PI.cancelRedemption(id, sess ? sess.account : '');
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXCHANGE_CANCEL', id);
          sendJson(res, 200, { ok: true, redemption: (r && r.redemption) || r });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : 500, { ok: false, error: '撤回失败：' + e.message });
        }
      })();
    });
    return;
  }
  if (url === '/api/exchange/redeem' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) {}
        const student = String(p.student || '').trim();
        const rewardId = String(p.rewardId || '').trim();
        if (!student || !rewardId) { sendJson(res, 400, { ok: false, error: '缺少学生或奖项' }); return; }
        try {
          const r = await PI.redeemFor(student, rewardId, sess ? sess.account : '');
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXCHANGE_REDEEM', `${student} 兑换 ${rewardId}（代兑直接批准）`);
          sendJson(res, 200, { ok: true, redemption: (r && r.redemption) || r });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : (e.code === 503 ? 503 : 500), { ok: false, error: '兑换失败：' + e.message });
        }
      })();
    });
    return;
  }
  if (url === '/api/exchange/redeem-custom' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) {}
        const student = String(p.student || '').trim();
        const itemName = String(p.name || '').trim();
        const cost = Math.round(Number(p.cost));
        const note = String(p.note || '').trim();
        if (!student) { sendJson(res, 400, { ok: false, error: '缺少学生姓名' }); return; }
        if (!itemName) { sendJson(res, 400, { ok: false, error: '请填写兑换物品名称' }); return; }
        if (!Number.isFinite(cost) || cost <= 0) { sendJson(res, 400, { ok: false, error: '消耗积分需大于 0' }); return; }
        try {
          const r = await PI.redeemCustom(student, itemName, cost, note, sess ? sess.account : '');
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', 'EXCHANGE_REDEEM_CUSTOM',
            `${student} 自定义代兑换 ${itemName} ${cost} 分`);
          sendJson(res, 200, { ok: true, redemption: (r && r.redemption) || r, message: (r && r.message) || '' });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : (e.code === 503 ? 503 : 500),
            { ok: false, error: '代兑换失败：' + e.message });
        }
      })();
    });
    return;
  }

  if ((url === '/api/exchange/approve' || url === '/api/exchange/reject') && req.method === 'POST') {
    const approve = url.endsWith('/approve');
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 64) req.destroy(); });
    req.on('end', () => {
      (async () => {
        let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) {}
        const id = String(p.id || '').trim();
        if (!id) { sendJson(res, 400, { ok: false, error: '缺少记录 id' }); return; }
        try {
          const actor = sess ? sess.account : '';
          const r = approve ? await PI.approveRedemption(id, actor) : await PI.rejectRedemption(id, actor);
          JX.audit(AUDIT_LOG, sess ? sess.account : '-', approve ? 'EXCHANGE_APPROVE' : 'EXCHANGE_REJECT', id);
          sendJson(res, 200, { ok: true, redemption: (r && r.redemption) || r });
        } catch (e) {
          sendJson(res, e.code === 404 ? 404 : 500, { ok: false, error: (approve ? '批准' : '拒绝') + '失败：' + e.message });
        }
      })();
    });
    return;
  }

  /* 作业加减分规则：以积分中心「作业完成」类别的配置为准
     GET /api/hw-points → { ok, source:'center'|'default', map:{excellent,done,poor,late,leave,miss} } */
  if (url === '/api/hw-points' && req.method === 'GET') {
    (async () => {
      try {
        const r = await PI.getHwRules();
        sendJson(res, 200, r);
      } catch (e) {
        sendJson(res, 200, {
          ok: false, source: 'default', error: e.message,
          map: { excellent: 4, done: 2, poor: 1, late: 0, leave: 0, miss: -1 },
        });
      }
    })();
    return;
  }

  if (url === '/api/admin/students/overview' && req.method === 'GET') {
    try {
      const ov = OV.buildOverview({
        range: qp.get('range'), from: qp.get('from'), to: qp.get('to'),
        subject: qp.get('subject'), class: qp.get('class'), q: qp.get('q'),
      });
      // 为学生姓名做兜底：确保 AI/导出两侧一致
      sendJson(res, 200, ov);
      try { UC.adminOp(sess.account, sess.role, 'VIEW_STUDENT_OVERVIEW', `范围=${ov.range.label} 学科=${ov.filters.subjectLabel} 班级=${ov.filters.class || '全部'}`); } catch (e) {}
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '学生总览读取失败：' + e.message });
    }
    return;
  }

  if (url === '/api/admin/students/export' && req.method === 'GET') {
    try {
      const ov = OV.buildOverview({
        range: qp.get('range'), from: qp.get('from'), to: qp.get('to'),
        subject: qp.get('subject'), class: qp.get('class'), q: qp.get('q'),
      });
      const csv = '\uFEFF' + OV.exportRows(ov).csv;       // BOM：Excel 双击不乱码
      const name = `学生情况总览_${new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      try { UC.adminOp(sess.account, sess.role, 'EXPORT_STUDENT_OVERVIEW', `范围=${ov.range.label} 学生=${ov.summary.students} 人`); } catch (e) {}
    } catch (e) {
      sendJson(res, 500, { ok: false, error: '导出失败：' + e.message });
    }
    return;
  }

  /* =====================================================================
   行动建议 —— 复用「学生情况总览」的 AI 风险识别，产出结构化干预建议。
   抽取为独立函数，供管理端 /api/admin/students/analyze 与导师端
   /api/mentor/actions/analyze 共用，避免逻辑重复。
   依赖（同处请求处理函数作用域内）：OV / readAIConfig / aiRemaining /
   aiDailyLimit / aiRecordUse / callDeepSeek / buildMetricsText / UC。
   ===================================================================== */
  function runAnalysis(payload, sess) {
    payload = payload || {};
    return new Promise((resolve, reject) => {
      let ov;
      try {
        ov = OV.buildOverview({
          range: payload.range, from: payload.from, to: payload.to,
          subject: payload.subject, class: payload.class, q: payload.q,
        });
      } catch (e) { return reject(new Error('分析失败：' + e.message)); }
      const cfg = readAIConfig();
      if (!cfg || !cfg.apiKey) {
        const err = new Error('未配置 AI 接口。请在服务器目录的 ai-config.json 中填写 DeepSeek apiKey（或设置环境变量 DEEPSEEK_API_KEY）后重启服务。');
        err.needKey = true;
        return reject(err);
      }
      const user = String(sess && sess.account || 'admin');
      if (aiRemaining(user) <= 0) {
        return reject(new Error(`今日 AI 调用次数已用完（上限 ${aiDailyLimit(user)} 次），请明天再试或到「账户管理」调高上限。`));
      }
      const prompt = OV.analysisPrompt(ov);
      aiRecordUse(user);
      callDeepSeek(cfg.apiKey, cfg.baseUrl, cfg.model, prompt)
        .then(content => {
          const parsed = OV.parseAnalysisResult(content);
          if (!parsed.ok) return reject(new Error(parsed.error || 'AI 返回解析失败'));
          // 用本地数据补全班级 / 关键指标，避免 AI 返回缺少字段
          const byName = {};
          (ov.students || []).forEach(s => { byName[s.name] = s; });
          const items = parsed.items.map(it => {
            const s = byName[it.name] || null;
            return Object.assign({}, it, {
              class: s ? (s.class || '') : '',
              subjects: s ? s.subjects : [],
              riskScoreLocal: s ? s.riskScore : null,
              metrics: s ? buildMetricsText(s) : '',
              _order: it.score == null ? 0 : it.score,
            });
          }).filter(it => byName[it.name]);          // 丢弃不存在于本次数据中的姓名
          const order = { high: 3, mid: 2, low: 1 };
          items.forEach(it => {
            const r = String(it.risk || '').toLowerCase();
            it.riskKey = (r.indexOf('high') >= 0 || r.indexOf('高') >= 0) ? 'high'
              : ((r.indexOf('mid') >= 0 || r.indexOf('中') >= 0) ? 'mid' : 'low');
            it._rank = (order[it.riskKey] || 0) * 1000 + (it._order || 0);
          });
          items.sort((a, b) => b._rank - a._rank);
          resolve({ items, summary: ov.summary, range: ov.range, filters: ov.filters, model: cfg.model || 'deepseek-reasoner' });
        })
        .catch(e => reject(e));
    });
  }

  if (url === '/api/admin/students/analyze' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1024 * 1024) req.destroy(); });
    req.on('end', () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: '请求体格式错误' }); return; }
      runAnalysis(payload, sess)
        .then(r => {
          sendJson(res, 200, {
            ok: true, generatedAt: Date.now(), model: r.model,
            range: r.range, filters: r.filters, summary: r.summary,
            items: r.items, remaining: aiRemaining(String(sess && sess.account || 'admin')),
          });
          try { UC.adminOp(String(sess && sess.account || 'admin'), sess.role, 'AI_STUDENT_OVERVIEW', `范围=${r.range.label} 识别 ${r.items.length} 名待关注学生`); } catch (e) {}
        })
        .catch(e => {
          if (e && e.needKey) sendJson(res, 400, { ok: false, error: e.message, needKey: true });
          else sendJson(res, 500, { ok: false, error: (e && e.message) || 'AI 分析失败' });
        });
    });
    return;
  }

  /* 把单个学生的关键指标压成一句话，随 AI 结果一起返回，便于导出时展示「引用数据」 */
  function buildMetricsText(s) {
    const parts = [];
    if (s.examCount) parts.push(`考试${s.examCount}次 均分${s.avgScore} 得分率${s.avgRate}%${s.delta != null ? ` 变化${s.delta > 0 ? '+' : ''}${s.delta}pt` : ''} 趋势${OV.trendText(s.trend)}`);
    else parts.push('考试数据缺失');
    if (s.homework.total) parts.push(`作业${s.homework.total}次 完成率${s.homework.doneRate}% 缺交${s.homework.absent} 补交${s.homework.late} 较差${s.homework.poor}`);
    else parts.push('作业数据缺失');
    parts.push(`积分${s.points}`);
    parts.push(`违纪${s.behavior.violationCount}次 迟到${s.behavior.lateDays}天 巡堂${s.behavior.patrolCount}次`);
    return parts.join('；');
  }

  // ---- 静态文件：入口页（系统选择） ----
  if (url === '/' || url === '/index.html') {
    fs.readFile(INDEX_HTML_FILE, (err, buf) => {
      if (err) { send(res, 500, '读取页面失败：' + err.message, 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, 'text/html; charset=utf-8');
    });
    return;
  }
  // ---- 静态文件：主页面（教学管理系统，含旧路径 /物理教学管理系统.html 兼容） ----
  if (decodedUrl === '/教学管理系统.html' || decodedUrl === '/物理教学管理系统.html') {
    fs.readFile(HTML_FILE, (err, buf) => {
      if (err) { send(res, 500, '读取页面失败：' + err.message, 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, 'text/html; charset=utf-8');
    });
    return;
  }
  // ---- 静态文件：导师管理系统 ----
  if (decodedUrl === '/导师管理系统.html' || url === '/mentor.html') {
    fs.readFile(MENTOR_HTML_FILE, (err, buf) => {
      if (err) { send(res, 500, '读取页面失败：' + err.message, 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, 'text/html; charset=utf-8');
    });
    return;
  }

  // ---- 静态资源：账号使用统计页（物理端与导师端共用同一份脚本） ----
  if (url === '/usage-page.js') {
    const usageJs = path.join(ROOT, 'usage-page.js');
    fs.readFile(usageJs, (err, buf) => {
      if (err) { send(res, 404, 'Not Found', 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, 'application/javascript; charset=utf-8');
    });
    return;
  }

  // ---- 静态资源：学校品牌 logo（易而知） ----
  if (url === '/logo.jpg' || url === '/logo.png' || url === '/favicon.png') {
    fs.readFile(path.join(ROOT, url.slice(1)), (err, buf) => {
      if (err) { send(res, 404, 'Not Found', 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, url.endsWith('.png') ? 'image/png' : 'image/jpeg');
    });
    return;
  }

  // ---- 静态资源（vendored 第三方库，如 html2canvas），仅允许项目内 vendor 目录 ----
  if (url.startsWith('/vendor/')) {
    const rel = decodeURIComponent(url.slice('/vendor/'.length));
    const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(ROOT, 'vendor', safe);
    if (!filePath.startsWith(path.join(ROOT, 'vendor'))) {
      send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeMap = {
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.json': 'application/json; charset=utf-8',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
    };
    const mime = mimeMap[ext] || 'application/octet-stream';
    fs.readFile(filePath, (err, buf) => {
      if (err) { send(res, 404, 'Not Found', 'text/plain; charset=utf-8'); return; }
      send(res, 200, buf, mime);
    });
    return;
  }

  send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
});

server.listen(PORT, HOST, () => {
  console.log('==============================================');
  console.log('  高三教学管理系统 已启动（' + Object.keys(SUBJECTS).length + ' 学科）');
  console.log('  请用浏览器打开： http://127.0.0.1:' + PORT);
  Object.values(SUBJECTS).forEach(s => {
    console.log('  · ' + s.label + '数据保存到： ' + s.file);
  });
  console.log('  公共数据保存到： ' + COMMON_DATA_FILE);
  console.log('  关闭本窗口即停止服务（数据已落盘，不会丢）');
  console.log('==============================================');
  // 积分数据源自检：两个外部服务是独立进程，没起来时「学生信息」页会自动降级，
  // 这里只提示，不阻塞启动。
  PI.init({});
  PI.health().then(h => {
    const c = h.center, x = h.exchange;
    console.log('  [积分数据源] 积分中心 ' + (c && c.ok ? '✓ 已连接（' + c.students + ' 名学生）' : '× 未连接：' + ((c && c.error) || '未知')));
    console.log('  [积分数据源] 积分兑换系统 ' + (x && x.ok ? '✓ 已连接' : '× 未连接：' + ((x && x.error) || '未知')));
  }).catch(() => {});
});

// ---- 可选 HTTPS 支持（网页安全访问用） ----
// 若同目录存在 cert.pem + key.pem，则额外监听 HTTPS 端口（默认 8443）。
// 证书生成：运行 node gen-cert.js（生成自签证书，仅用于内网/测试）。
const CERT_FILE = path.join(ROOT, 'cert.pem');
const KEY_FILE = path.join(ROOT, 'key.pem');
if (fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE)) {
  try {
    const httpsServer = https.createServer({
      cert: fs.readFileSync(CERT_FILE),
      key: fs.readFileSync(KEY_FILE),
    }, (req, res) => {
      // 复用同一套请求处理逻辑
      server.emit('request', req, res);
    });
    httpsServer.listen(HTTPS_PORT, HOST, () => {
      console.log('  🔒 HTTPS 已启用： https://127.0.0.1:' + HTTPS_PORT);
      console.log('  ⚠ 注意：自签证书仅适合内网测试，正式对外请使用受信任 CA 证书');
    });
  } catch (e) {
    console.error('  [HTTPS 启动失败] ' + e.message + '（可删除 cert.pem/key.pem 关闭 HTTPS）');
  }
}

/* =====================================================================
   运维保障区：数据落地兜底 / 过期会话回收 / 启动自检
   ===================================================================== */

// 1) 进程退出前，确保节流窗口中尚未落盘的数据被写入磁盘，避免最后几秒的改动丢失
function flushBeforeExit(reason) {
  try { JX.flushAll(); } catch (e) { /* 已尽力 */ }
  try { UC.flush(true); } catch (e) { /* 已尽力 */ }
  console.log(`[退出] ${reason}，数据已同步到磁盘`);
}
process.on('exit', () => { try { JX.flushAll(); } catch (e) {} try { UC.flush(true); } catch (e) {} });
process.on('SIGINT', () => { flushBeforeExit('收到 Ctrl+C'); process.exit(0); });
process.on('SIGTERM', () => { flushBeforeExit('收到终止信号'); process.exit(0); });
process.on('uncaughtException', (e) => {
  // 未捕获异常不再直接崩进程，先把数据安全落盘
  console.error('[未捕获异常]', e && e.stack ? e.stack : e);
  try { JX.flushAll(); } catch (x) {}
  try { UC.flush(true); } catch (x) {}
});

// 2) 每 30 分钟回收过期会话，防止长期运行后 Map 缓慢膨胀
//    同时结算统计模块里的静默会话（无心跳超过 10 分钟视为离开）
const pruneTimer = setInterval(() => {
  JX.sessionPrune();
  try {
    const n = UC.pruneSessions();
    if (n) UC.flush(true);
  } catch (e) { /* 忽略 */ }
}, 30 * 60 * 1000);
if (pruneTimer.unref) pruneTimer.unref();

// 4) 四类备份调度器：每小时自检，触发「① 系统级周备份」与「② 系统级月备份」。
//    启动即检查一次，补上服务离线期间错过的触发点；异常绝不影响服务运行。
const backupScheduler = BC.createScheduler(BACKUP_DIR, {
  onBackup: (kind, name) => {
    try { JX.audit(AUDIT_LOG, 'system', 'BACKUP', `系统级${kind === 'weekly' ? '周' : '月'}备份完成：${name}`); } catch (e) {}
    console.log(`  💾 系统级${kind === 'weekly' ? '周' : '月'}备份：${name}`);
  },
  onError: (e) => { console.error('  [备份调度失败]', e && e.message); },
});
backupScheduler.start();
if (process.env.JX_BACKUP_SCHEDULER === '0') backupScheduler.stop();

// 3) 启动时执行一次历史内联图片迁移 + 备份轮转（下面 if 之前定义，避免引用提升问题）
//    把 JSON 里残留的 base64 图片抽出到 photos/ 目录，数据文件体积会明显下降
(function migrateStart() {
  try {
    let total = 0, bytes = 0;
    const targets = [COMMON_DATA_FILE, MENTOR_DATA_FILE];
    for (const key of Object.keys(SUBJECTS)) targets.push(SUBJECTS[key].file);

    for (const f of targets) {
      if (!fs.existsSync(f)) continue;
      let obj;
      try { obj = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
      const r = JX.externImages(obj, PHOTOS_DIR, '/api/photo/');
      if (r.count > 0) {
        JX.forgetFile(f);
        JX.writeFile(f, obj, true);
        total += r.count;
        bytes += r.savedBytes;
        console.log(`  🖼  ${path.basename(f)}：外置 ${r.count} 张图片，文件减小约 ${Math.round(r.savedBytes / 1024)}KB`);
      }
    }
    if (total > 0) {
      console.log(`  ✅ 图片存储优化：共 ${total} 张图片改为独立文件，数据文件累计减小约 ${Math.round(bytes / 1024)}KB`);
    }
  } catch (e) {
    console.error('  [图片迁移失败]', e.message);
  }

  // 导师数据拆分迁移：把共享文件里的「私有记录字段」按导师账号拆到独立文件
  // （一次性：迁移后在共享文件打 _privateMigrated 标记，避免重复）
  try {
    if (fs.existsSync(MENTOR_DATA_FILE)) {
      const shared = JSON.parse(fs.readFileSync(MENTOR_DATA_FILE, 'utf8'));
      if (shared && !shared._privateMigrated) {
        let moved = 0;
        const byAccount = {};   // account -> { 字段 -> 数组 }
        for (const field of MENTOR_PRIVATE_FIELDS) {
          const arr = shared[field];
          if (!Array.isArray(arr) || arr.length === 0) { delete shared[field]; continue; }
          arr.forEach(rec => {
            const acc = rec && rec.teacher ? String(rec.teacher) : '';
            if (!acc) return;
            if (!byAccount[acc]) byAccount[acc] = {};
            if (!byAccount[acc][field]) byAccount[acc][field] = [];
            byAccount[acc][field].push(rec);
            moved++;
          });
          delete shared[field];
        }
        for (const acc of Object.keys(byAccount)) {
          const existing = readMentorPrivate(acc);
          const merged = {};
          for (const field of MENTOR_PRIVATE_FIELDS) {
            const old = existing[field] || [];
            const add = byAccount[acc][field] || [];
            const map = new Map();
            [...old, ...add].forEach(r => { if (r && r.id) map.set(r.id, r); });
            merged[field] = Array.from(map.values());
          }
          writeMentorPrivate(acc, merged, true);
        }
        shared._privateMigrated = true;
        JX.forgetFile(MENTOR_DATA_FILE);
        JX.writeFile(MENTOR_DATA_FILE, shared, true);
        if (moved > 0) console.log(`  🔀 导师数据拆分：${moved} 条私有记录已按 ${Object.keys(byAccount).length} 个导师拆到独立文件`);
      }
    }
  } catch (e) {
    console.error('  [导师数据拆分迁移失败]', e.message);
  }

  // 备份轮转：保留 30 天、每天最多 3 份、总数不超过 400 份；
  // 若设置了环境变量 JX_BACKUP_MIRROR，还会额外同步一份到该目录（建议指向 U 盘/网盘同步目录）
  try {
    const r = JX.rotateBackups(BACKUP_DIR, {
      keepDays: 30,
      keepPerDay: 3,
      maxFiles: 400,
      mirrorDir: process.env.JX_BACKUP_MIRROR || ''
    });
    if (r.removed > 0) console.log(`  🧹 备份清理：删除过期备份 ${r.removed} 份（保留最近 30 天，每天至多 3 份）`);
    if (r.mirrored > 0) console.log(`  📦 异地备份：同步 ${r.mirrored} 份到 ${process.env.JX_BACKUP_MIRROR}`);
  } catch (e) {
    console.error('  [备份整理失败]', e.message);
  }

  // AI 密钥安全自检
  try {
    const cfgRaw = fs.existsSync(AI_CONFIG_FILE)
      ? JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8')) : null;
    if (cfgRaw && cfgRaw.apiKey && !process.env.DEEPSEEK_API_KEY) {
      console.log('  ⚠ 检测到 ai-config.json 中仍以明文存放 AI 密钥，建议改用环境变量：');
      console.log('    编辑并运行目录下的「一键设置AI密钥.bat」，设置后密钥不再落盘。');
    }
    if (process.env.DEEPSEEK_API_KEY) {
      console.log('  🔑 AI 密钥已取自环境变量 DEEPSEEK_API_KEY');
    }
  } catch (e) { /* 配置缺失时忽略 */ }
})();

// 4) 加载账号使用统计数据（登录次数 / 在线时长 / 输入量 / 数据量）
UC.load();
