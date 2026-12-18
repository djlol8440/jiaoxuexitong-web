/* =====================================================================
   jxcore.js —— 高三教学管理系统 安全与存储增强模块
   零第三方依赖，仅依赖 Node 内置模块。

   提供能力：
     1. 会话管理（Cookie / X-Session 双通道签发与校验）
     2. 安全网关（同源 CORS 策略 + 路由分级鉴权）
     3. 带一致性视图的节流写入（降低大 JSON 全量序列化卡顿）
     4. 数据 revision 乐观锁（防止多人并发编辑静默覆盖）
     5. 备份轮转清理（保留策略 + 异地备份目录）
     6. 内联图片外置（把 JSON 里的 base64 图片抽到独立目录）
     7. 审计日志（谁在什么时间改了什么）
   注意：本模块刻意保持无状态化设计以便单文件拷走即可运行。
   ===================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* =====================================================================
   一、会话管理
   ===================================================================== */
const SESSION_TTL = 12 * 60 * 60 * 1000;    // 会话最长 12 小时
const SESSION_IDLE = 5 * 60 * 60 * 1000;    // 连续 5 小时无操作自动失效
const sessions = new Map();                 // token -> { account, role, createdAt, last }
const accountToken = new Map();             // account -> token（单账号单会话：后登录踢前登录）

/**
 * 签发会话，返回 token。
 *
 * 单账号单会话策略：同一账号再次登录时，旧的会话 token 会被立即作废（踢下线），
 * 保证「同一时间一个账号只允许一个有效会话」，避免两人用同一账号同时改数据互相覆盖。
 * 被踢的旧客户端下一次任何请求都会因 token 失效而收到 401。
 */
function sessionIssue(account, role) {
  const token = crypto.randomBytes(24).toString('base64url');
  // 踢掉该账号已有的旧会话（若存在）
  const oldToken = accountToken.get(account);
  if (oldToken && sessions.has(oldToken)) sessions.delete(oldToken);
  sessions.set(token, { account, role, createdAt: Date.now(), last: Date.now() });
  accountToken.set(account, token);
  return token;
}

/** 校验会话；有效则顺延 last 并返回会话对象，无效返回 null */
function sessionGet(token) {
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  const now = Date.now();
  if (now - s.createdAt > SESSION_TTL || now - s.last > SESSION_IDLE) {
    sessions.delete(token);
    if (accountToken.get(s.account) === token) accountToken.delete(s.account);
    return null;
  }
  s.last = now;
  return s;
}

function sessionDrop(token) {
  if (!token) return;
  const s = sessions.get(token);
  if (s) {
    if (accountToken.get(s.account) === token) accountToken.delete(s.account);
    sessions.delete(token);
  }
}

/** 清理过期会话，避免长期运行内存缓慢增长 */
function sessionPrune() {
  const now = Date.now();
  for (const [k, v] of sessions) {
    if (now - v.createdAt > SESSION_TTL || now - v.last > SESSION_IDLE) {
      sessions.delete(k);
      if (accountToken.get(v.account) === k) accountToken.delete(v.account);
    }
  }
}

/* =====================================================================
   二、安全网关
   ===================================================================== */

// 允许跨域访问本站 API 的额外来源（一般留空即可；如接入了备案域名可填 https://xxx.com，多个用逗号分隔）
const ALLOWED_ORIGINS = (process.env.JX_ALLOW_ORIGIN || '')
  .split(',').map(s => s.trim()).filter(Boolean);

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  String(raw).split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

/**
 * 取出请求中的会话 token。
 * 浏览器走 Cookie（img/fetch 自动携带），安卓等原生客户端走 X-Session 请求头。
 */
function sessionTokenFrom(req) {
  const h = req.headers['x-session'];
  if (h) return String(h);
  const c = parseCookies(req);
  return c.sid || '';
}

/**
 * 同源判定：只有来自本站页面（或显式白名单）的浏览器请求才允许跨域。
 * 无 Origin 头的请求（原生 APP / curl / 服务器间调用）不属于浏览器跨域场景，直接放行。
 */
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host || '';
  try {
    if (new URL(origin).host === host) return true;
  } catch (e) { /* 非法 Origin 一律拒绝 */ }
  return ALLOWED_ORIGINS.indexOf(origin) >= 0;
}

/** 是否需要对静态资源之外的接口做登录保护 */
function isApi(url) { return url.startsWith('/api/'); }

const PUBLIC_APIS = new Set([
  '/api/auth',          // 登录本身不能要求已登录
  '/api/ping',          // 存活探测（局域网发现用）
]);

const ADMIN_APIS = new Set([
  '/api/admin/add-students',
  '/api/admin/remove-students',
  '/api/admin/restore-students',
  '/api/admin/student-photo',
  '/api/admin/student-photo/delete',
  '/api/admin/accounts',
  '/api/admin/mentors',
  '/api/backup/restore',      // 用旧备份覆盖当前数据，风险极高，仅管理员
  '/api/accounts/usage',
  '/api/ai/usage',
  // ---- 管理员：跨学科总览（管理首页用） ----
  '/api/admin/overview',
  // ---- 管理员：学生情况总览（聚合/导出/AI 分析，仅 admin） ----
  '/api/admin/students/overview',
  '/api/admin/students/export',
  '/api/admin/students/analyze',
  // ---- 管理员：账号使用统计（仅 admin 可查） ----
  '/api/admin/usage/overview',
  '/api/admin/usage/detail',
  '/api/admin/usage/export',
  '/api/admin/usage/adminlog',
  // ---- 管理员：导师数据导出（导师使用数据 + 名下学生全量数据） ----
  // 注意：这两个接口已下放到 auth 级 —— 导师本人也要能从「学生管理」导出自己的数据。
  // 越权判定在 server.js 里做：admin 可导出任意导师，其他人只能导出自己（sess.account === account）。
  // ---- 管理员：导师履职监督（跨账号读私有记录后聚合） ----
  '/api/mentor/supervision',
]);

/**
 * 路由分级：public（无需登录）/ auth（需登录）/ admin（需管理员）
 */
function classify(url, method) {
  if (!isApi(url)) return 'public';
  if (PUBLIC_APIS.has(url)) return 'public';
  if (ADMIN_APIS.has(url)) return 'admin';
  if (url === '/api/ai/config' && method === 'POST') return 'admin';
  if (url === '/api/ai/config' && method === 'GET') return 'auth';
  // 其余数据读写一律要求登录
  return 'auth';
}

/**
 * 统一出口校验。返回 null 表示放行，否则返回 { code, error }。
 * @param {object} req
 * @param {object} sess 会话对象（可能为 null）
 * @param {string} url  路径
 * @param {string} method
 * @param {string} subjectLabel 当前请求涉及的学科中文名（用于越权判定）
 */
function guard(req, sess, url, method, subjectLabel) {
  // 1) 跨域：非同源来源直接拒绝（浏览器层面的兜底栅栏）
  if (!originAllowed(req)) {
    return { code: 403, error: '跨域请求已被拒绝（来源不在白名单内）' };
  }

  const level = classify(url, method);
  if (level === 'public') return null;

  // 2) 登录态
  if (!sess) return { code: 401, error: '登录已失效，请重新登录', needLogin: true };
  if (level === 'auth') {
    // 写操作额外约束：家长账号是只读角色
    if (sess.role === 'family' && method !== 'GET') {
      return { code: 403, error: '家长账号为只读账号，不能修改数据' };
    }
    return null;
  }

  // 3) 管理员专属
  if (level === 'admin') {
    if (sess.role !== 'admin') return { code: 403, error: '仅管理员可执行此操作' };
  }
  return null;
}

/**
 * 学科数据越权判定：学科账号只能写自己的学科。
 * @param {object} sess
 * @param {string} accountKey  目标学科账号键（如 'physics'），null 表示非学科数据（放行）
 * @param {string} displayLabel 用于错误提示的中文名（如「物理」）
 * @returns null 表示允许，否则返回 { code, error }
 */
function guardSubjectWrite(sess, accountKey, displayLabel) {
  if (!sess) return { code: 401, error: '登录已失效，请重新登录', needLogin: true };
  if (sess.role === 'admin') return null;
  if (sess.role === 'family') return { code: 403, error: '家长账号为只读账号，不能修改数据' };
  if (accountKey && sess.account === accountKey) return null;
  // 导师系统的数据由导师登录后写入，用一个宽松但明确的规则放行非学科数据
  if (accountKey === null) return null;
  return {
    code: 403,
    error: `当前账号（${sess.account}）无权修改「${displayLabel || accountKey}」的数据，请切换到对应学科账号`
  };
}

/* =====================================================================
   三、一致性写入视图 + 节流落盘
   ===================================================================== */
const FLUSH_DELAY = 400;                 // 合并 400ms 内的连续写入
const latestView = new Map();            // file -> obj（内存中最新已接受的数据）
const dirtyTimers = new Map();           // file -> setTimeout

function ensureDirOf(file) {
  const d = path.dirname(file);
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

/** 真正的原子落盘 */
function flushFile(file) {
  const obj = latestView.get(file);
  if (obj === undefined) return;
  try {
    ensureDirOf(file);
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('[写入失败]', file, e.message);
  }
}

/**
 * 写入数据：立即更新内存视图（保证后续读取一致），磁盘落盘做节流合并。
 * @param {boolean} immediate true 表示立即落盘（重要操作用）
 */
function writeFile(file, obj, immediate) {
  latestView.set(file, obj);
  rememberVersion(file, obj);          // 留存版本快照，作为后续三向合并的基线
  const existed = dirtyTimers.get(file);
  if (immediate) {
    if (existed) { clearTimeout(existed); dirtyTimers.delete(file); }
    flushFile(file);
    return;
  }
  if (existed) return;                    // 已有等待中的写入，合并即可
  const t = setTimeout(() => {
    dirtyTimers.delete(file);
    flushFile(file);
  }, FLUSH_DELAY);
  dirtyTimers.set(file, t);
}

/** 读取：优先返回内存最新视图，避免节流窗口内读到旧数据 */
function readFile(file) {
  if (latestView.has(file)) return latestView.get(file);
  try {
    if (fs.existsSync(file)) {
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      latestView.set(file, obj);
      rememberVersion(file, obj);       // 客户端读到的版本要能回溯，合并时才能取到基线
      return obj;
    }
  } catch (e) {
    console.error('[数据读取失败]', file, e.message);
  }
  return null;
}

function forgetFile(file) { latestView.delete(file); }

/** 立即把待落盘数据全部写入磁盘（进程退出前必须调用） */
function flushAll() {
  const files = Array.from(dirtyTimers.keys());
  for (const f of files) {
    const t = dirtyTimers.get(f);
    if (t) clearTimeout(t);
    dirtyTimers.delete(f);
    flushFile(f);
  }
}

/* =====================================================================
   四、revision 乐观锁
   ===================================================================== */
function revOf(obj) {
  return crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex').slice(0, 10);
}

/* =====================================================================
   四之二、版本快照 + 三向自动合并
   ---------------------------------------------------------------------
   背景：老师保存时是整个数据对象一次性上传。若两位老师同时编辑同一份数据，
   早期方案发现版本落后就整体拒绝，导致老师刚录完的一屏成绩要全部重填。

   现在的做法是「三向合并」：以「用户读到的版本 base」为共同祖先，
   与「用户提交的 mine」「服务器当前的 theirs」三方比对：
     · 用户没改、别人改了 → 采用别人的
     · 用户改了、别人没改 → 采用用户的
     · 两人都改了但不是同一处 → 两处改动都保留
     · 同一个具体字段两人改成不同值 → 才真正冲突
   由于每类记录都有稳定的 id，合并能精确到「某一条记录的某个字段」，
   日常绝大多数并发编辑都会被自动合并，老师完全无感。
   ===================================================================== */

/** 每个数据文件保留的历史版本数（用于三向合并取基线 + 时光机） */
const MAX_VERSIONS = 10;
const versionCache = new Map();      // file -> Map(rev -> { obj, t, size })

function cloneDeep(v) {
  if (v === undefined || v === null) return v;
  try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
}

function sameValue(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
}

/** 记录某个版本的内容快照（供之后做三向合并的基线） */
function rememberVersion(file, obj) {
  if (obj === undefined || obj === null) return;
  let m = versionCache.get(file);
  if (!m) { m = new Map(); versionCache.set(file, m); }
  const rev = revOf(obj);
  if (m.has(rev)) { m.get(rev).t = Date.now(); return; }
  const kb = Math.round(JSON.stringify(obj).length / 1024);
  // 大文件少留几个版本，避免内存占用过高
  const keep = kb > 200 ? 4 : MAX_VERSIONS;
  m.set(rev, { obj: cloneDeep(obj), t: Date.now(), size: kb });
  while (m.size > keep) {
    let oldestKey = null, oldestAt = Infinity;
    for (const [k, v] of m) { if (v.t < oldestAt) { oldestAt = v.t; oldestKey = k; } }
    if (oldestKey === null) break;
    m.delete(oldestKey);
  }
}

function versionByRev(file, rev) {
  if (!rev) return null;
  const m = versionCache.get(file);
  if (!m) return null;
  const e = m.get(rev);
  return e ? e.obj : null;
}

/** 列出某文件的历史版本（新的在前），供「时光机」查看与回滚 */
function listVersions(file) {
  const m = versionCache.get(file);
  if (!m) return [];
  const cur = readFile(file);
  const curRev = cur === null ? '' : revOf(cur);
  return Array.from(m.entries())
    .map(([rev, v]) => ({
      rev,
      time: new Date(v.t).toISOString(),
      size: v.size,
      current: rev === curRev
    }))
    .sort((a, b) => (a.t < b.t ? 1 : -1));
}

function forgetVersions(file) { versionCache.delete(file); }

/* ---------------- 三向合并实现 ---------------- */

const idKeyOf = v => (v && typeof v === 'object' && !Array.isArray(v) && v.id !== undefined)
  ? String(v.id) : null;

/**
 * @returns { value, conflicts: [{path, mine, theirs}] }
 */
function merge3(base, mine, theirs, path, conflicts) {
  path = path || '';
  conflicts = conflicts || [];

  // 双方都比较或未变更的快速通道
  if (sameValue(mine, theirs)) return { value: mine, conflicts };
  if (sameValue(mine, base)) return { value: theirs, conflicts };     // 我没动 → 用对方的
  if (sameValue(theirs, base)) return { value: mine, conflicts };     // 对方没动 → 用我的

  const isArr = Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(base);
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  if (isArr) return mergeArray(base, mine, theirs, path, conflicts);
  if (isObj(mine) && isObj(theirs) && isObj(base)) {
    const out = {};
    const keys = new Set([].concat(Object.keys(base), Object.keys(mine), Object.keys(theirs)));
    for (const k of keys) {
      const r = merge3(base[k], mine[k], theirs[k], path ? path + '.' + k : k, conflicts);
      if (r.value !== undefined) out[k] = r.value;
    }
    return { value: out, conflicts };
  }

  // 叶子冲突：以提交方为准，但记录下来让用户知晓
  conflicts.push({ path, mine, theirs, base });
  return { value: mine, conflicts };
}

function mergeArray(base, mine, theirs, path, conflicts) {
  // 若元素带 id，就按 id 精确配对 —— 这是最理想的情况
  const all = [].concat(base, mine, theirs).filter(v => v && typeof v === 'object' && !Array.isArray(v));
  const usable = all.length > 0 && all.every(v => idKeyOf(v) !== null);

  if (usable) {
    const mapFrom = arr => {
      const m = new Map();
      arr.forEach(v => { const i = idKeyOf(v); if (i !== null) m.set(i, v); });
      return m;
    };
    const b = mapFrom(base), mi = mapFrom(mine), th = mapFrom(theirs);
    const ids = new Set([].concat(Array.from(b.keys()), Array.from(mi.keys()), Array.from(th.keys())));
    const out = [];
    for (const id of ids) {
      const r = merge3(b.get(id), mi.get(id), th.get(id), `${path}[id=${id}]`, conflicts);
      if (r.value !== undefined) out.push(r.value);
    }
    return { value: out, conflicts };
  }

  // 无 id 的数组：按「元素内容」做增删合并。
  // 一方新增的都保留；一方删除且在另一方没被动过的才真正删除；两边都改同一元素的情形记为冲突。
  const keyOf = v => (v && typeof v === 'object') ? JSON.stringify(v) : String(v);
  const setFrom = arr => { const s = new Set(); arr.forEach(v => s.add(keyOf(v))); return s; };
  const sBase = setFrom(base), sMine = setFrom(mine), sTheirs = setFrom(theirs);

  const out = mine.slice();
  const inMine = setFrom(mine);
  for (const v of theirs) {
    const k = keyOf(v);
    if (inMine.has(k)) continue;      // 我这边已经有
    if (sBase.has(k)) continue;       // 原本就有 → 说明是我删掉的，尊重删除
    out.push(v);                      // 对方新增的，补进来
  }
  // 检测同一位置被双方改成不同内容的情况
  const removedByMe = base.filter(v => !sMine.has(keyOf(v)));
  for (const v of removedByMe) {
    if (!sTheirs.has(keyOf(v))) continue;   // 对方也删了或保留原样
    // 我删了（或改了）它，对方还保留 → 记为冲突便于追溯
    conflicts.push({ path: path + '[项]', mine: null, theirs: v, base: v });
  }
  return { value: out, conflicts };
}

/**
 * 冲突校验：客户端带回它读到的 rev，与服务端当前 rev 比对。
 * @returns { conflict:boolean, current:string }
 */
function checkRev(currentObj, clientRev) {
  const cur = currentObj === null ? '' : revOf(currentObj);
  if (!clientRev) return { conflict: false, current: cur };   // 旧客户端未带 rev：放行，保证向后兼容
  return { conflict: String(clientRev) !== cur, current: cur };
}

/* =====================================================================
   五、备份轮转
   ===================================================================== */
/**
 * 提取备份文件的分组标识：同一个学科/同一类数据的备份归为一组。
 * 例：教学数据备份_物理_20260924-143500.json -> 教学数据备份_物理
 * 这样每天的保留名额是「每个学科各 N 份」，而不是全局抢名额，
 * 避免出现「只保留最新 3 个学科、其余学科的备份全被删」的情况。
 */
function backupGroup(name) {
  const base = String(name).replace(/\.json$/, '');
  const m = /^(.*)_(\d{8}-\d{6})(?:_\d+)?$/.exec(base);
  return m ? m[1] : base;
}

/**
 * 按保留策略清理备份目录。
 * 三个约束同时生效：
 *   1) 超过 keepDays 天的删除；
 *   2) 同一分组内、同一天最多保留 keepPerDay 份；
 *   3) 总文件数上限 maxFiles（兜底，防止极端情况下撑爆磁盘）。
 * @param {string} dir 备份目录
 * @param {object} opt { keepDays, keepPerDay, maxFiles, mirrorDir }
 * @returns { removed:number, mirrored:number }
 */
function rotateBackups(dir, opt) {
  opt = opt || {};
  const keepDays = opt.keepDays == null ? 60 : opt.keepDays;
  const keepPerDay = opt.keepPerDay == null ? 5 : opt.keepPerDay;
  const maxFiles = opt.maxFiles == null ? 800 : opt.maxFiles;
  const mirrorDir = opt.mirrorDir || '';

  if (!fs.existsSync(dir)) return { removed: 0, mirrored: 0 };
  let infos = [];
  try {
    infos = fs.readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { f, mtime: st.mtimeMs };
      });
  } catch (e) { return { removed: 0, mirrored: 0 }; }

  infos.sort((a, b) => b.mtime - a.mtime);   // 新的在前
  const now = Date.now();
  const keepSet = new Set();
  const perGroupDay = new Map();

  for (const it of infos) {
    if (now - it.mtime > keepDays * 86400000) continue;          // 超出保留天数
    const key = backupGroup(it.f) + '|' + new Date(it.mtime).toISOString().slice(0, 10);
    const n = perGroupDay.get(key) || 0;
    if (n >= keepPerDay) continue;                                // 该学科该天的名额已满
    perGroupDay.set(key, n + 1);
    keepSet.add(it.f);
  }
  // 总量兜底：即使都在天数内，也只保留最新的 maxFiles 个
  let kept = 0;
  for (const it of infos) {
    if (!keepSet.has(it.f)) continue;
    if (kept >= maxFiles) keepSet.delete(it.f);
    else kept++;
  }

  let removed = 0;
  for (const it of infos) {
    if (keepSet.has(it.f)) continue;
    try { fs.unlinkSync(path.join(dir, it.f)); removed++; } catch (e) { /* 占用中则跳过 */ }
  }

  // 异地镜像：把保留下来的备份同步到第二个目录（U 盘 / 网盘同步文件夹）
  let mirrored = 0;
  if (mirrorDir) {
    try {
      if (!fs.existsSync(mirrorDir)) fs.mkdirSync(mirrorDir, { recursive: true });
      for (const f of keepSet) {
        const src = path.join(dir, f);
        const dst = path.join(mirrorDir, f);
        const need = !fs.existsSync(dst) ||
          fs.statSync(src).size !== fs.statSync(dst).size;
        if (need) { fs.copyFileSync(src, dst); mirrored++; }
      }
    } catch (e) {
      console.error('[异地备份失败]', e.message);
    }
  }
  return { removed, mirrored };
}

/* =====================================================================
   六、内联图片外置
   ===================================================================== */
const DATAURL_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/;

/**
 * 把对象里体积较大的 base64 图片抽出成独立文件，原字段替换为可访问的 URL。
 * 网页端用 <img src> 渲染，dataURL 与 URL 都能显示，因此改造对网页透明。
 * @param {object} root   数据结构（原地修改）
 * @param {string} outDir 图片落地目录
 * @param {string} urlPrefix 替换后的 URL 前缀，如 '/api/photo/'
 * @param {number} minLen 小于该长度的内联图片不处理（避免把图标也拆出去）
 * @returns { count:number, savedBytes:number }
 */
function externImages(root, outDir, urlPrefix, minLen) {
  minLen = minLen == null ? 1024 : minLen;
  let count = 0, saved = 0;
  const seen = new Set();

  function walk(node) {
    if (node === null || typeof node !== 'object') return;
    if (seen.has(node)) return;                 // 防止循环引用导致死循环
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const v = node[i];
        if (typeof v === 'string') node[i] = conv(v);
        else walk(v);
      }
      return;
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (typeof v === 'string') node[k] = conv(v);
      else walk(v);
    }
  }

  function conv(str) {
    if (str.length < minLen) return str;
    const m = DATAURL_RE.exec(str);
    if (!m) return str;
    try {
      const mime = m[1];
      const ext = mime.indexOf('png') >= 0 ? 'png'
        : (mime.indexOf('gif') >= 0 ? 'gif' : 'jpg');
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length) return str;
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const file = 'b_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex') + '.' + ext;
      fs.writeFileSync(path.join(outDir, file), buf);
      count++;
      saved += str.length;
      return urlPrefix + file;
    } catch (e) {
      console.error('[图片外置失败]', e.message);
      return str;
    }
  }

  walk(root);
  return { count, savedBytes: saved };
}

/* =====================================================================
   七、审计日志
   ===================================================================== */
const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

function audit(file, who, action, detail) {
  try {
    let out = fs.createWriteStream(file, { flags: 'a' });
    const line = `[${new Date().toISOString()}] ${who || '-'} ${action} ${detail || ''}\n`;
    out.end(line, () => {
      try {
        const st = fs.statSync(file);
        if (st.size > AUDIT_MAX_BYTES) {
          // 超过阈值则截取尾部，避免日志无限增长
          const txt = fs.readFileSync(file, 'utf8');
          fs.writeFileSync(file, txt.slice(-Math.floor(AUDIT_MAX_BYTES * 0.6)), 'utf8');
        }
      } catch (e) { /* 忽略轮转异常 */ }
    });
  } catch (e) { /* 日志失败不影响主流程 */ }
}

module.exports = {
  // 会话
  sessionIssue, sessionGet, sessionDrop, sessionPrune, sessionTokenFrom,
  // 安全
  originAllowed, classify, guard, guardSubjectWrite, isApi, parseCookies,
  // 写入
  writeFile, readFile, flushAll, flushFile, forgetFile,
  // 乐观锁
  revOf, checkRev,
  // 三向合并 / 版本快照
  merge3, rememberVersion, versionByRev, listVersions, forgetVersions, sameValue,
  // 备份
  rotateBackups,
  // 图片
  externImages,
  // 日志
  audit,
};
