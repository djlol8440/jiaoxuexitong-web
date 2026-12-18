/* 公共工具：请求封装、提示、格式化、多端实时同步 */
(function () {
  'use strict';

  async function request(url, options = {}) {
    const opts = {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin'
    };
    if (options.body) opts.body = JSON.stringify(options.body);
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch (e) { data = { ok: false, error: '服务响应异常' }; }
    if (!res.ok || !data.ok) {
      const err = new Error(data.error || '请求失败');
      err.status = res.status;
      throw err;
    }
    // 自己刚改过数据：以最新版本号为基线，避免把自身操作当成别人的更新
    if (opts.method !== 'GET') rebaseVersion();
    return data.data;
  }

  const api = {
    get: (u) => request(u),
    post: (u, body) => request(u, { method: 'POST', body }),
    put: (u, body) => request(u, { method: 'PUT', body }),
    del: (u) => request(u, { method: 'DELETE' })
  };

  function toast(message, type = '') {
    let wrap = document.querySelector('.toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s, transform .25s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-8px)';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function fmtTime(iso) {
    const d = new Date(iso);
    const now = new Date();
    const diff = now - d;
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
    if (diff < 86400e3 && d.getDate() === now.getDate()) {
      return '今天 ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }
    const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return md + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function initials(name) {
    return String(name || '?').slice(-2);
  }

  // ------------------------------------------------------------------
  // 多端同步：SSE 实时推送 + 版本号轮询兜底
  // 同一账号可在多台设备登录，任何一端改动都会让其他端自动刷新
  // ------------------------------------------------------------------
  let knownRev = null;
  let syncHandler = null;
  let statusHandler = null;
  let sseStatus = 'connecting';
  let es = null;
  let pollTimer = null;
  let reconnectDelay = 2000;
  let reconnectTimer = null;

  function emitStatus(state) {
    if (state === sseStatus) return;
    sseStatus = state;
    if (statusHandler) { try { statusHandler(state); } catch (e) { /* ignore */ } }
  }

  function fireSync(rev) {
    if (!syncHandler) return;
    try { syncHandler({ type: 'sync', payload: { rev }, rev }); } catch (e) { /* ignore */ }
  }

  /** 拉取服务端版本号；与本地不同则触发一次同步 */
  async function checkVersion(force) {
    try {
      const v = await request('/api/version');
      if (knownRev === null || force) { knownRev = v.rev; return v; }
      if (v.rev !== knownRev) {
        knownRev = v.rev;
        fireSync(v.rev);
      }
      return v;
    } catch (e) {
      return null;
    }
  }

  /** 自己写完数据后重新对齐版本号（不触发额外刷新） */
  function rebaseVersion() {
    knownRev = null;
    checkVersion(false);
  }

  function connectSSE() {
    if (!window.EventSource) { emitStatus('polling'); return; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (es) { try { es.close(); } catch (e) { /* ignore */ } }
    es = new EventSource('/api/events');
    es.onopen = () => {
      reconnectDelay = 2000;
      emitStatus('online');
    };
    es.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (!msg || !msg.type) return;
      emitStatus('online');
      if (msg.type === 'connected') {
        if (knownRev !== null && typeof msg.rev === 'number' && msg.rev !== knownRev) {
          knownRev = msg.rev;
          fireSync(msg.rev);
        } else if (typeof msg.rev === 'number') {
          knownRev = msg.rev;
        }
        return;
      }
      if (typeof msg.rev === 'number') knownRev = msg.rev;
      if (syncHandler) {
        try { syncHandler(msg); } catch (err) { /* ignore */ }
      }
    };
    es.onerror = () => {
      emitStatus('offline');
      try { es.close(); } catch (e) { /* ignore */ }
      es = null;
      reconnectTimer = setTimeout(() => {
        reconnectDelay = Math.min(reconnectDelay * 1.6, 10000);
        connectSSE();
      }, reconnectDelay);
    };
  }

  /**
   * 订阅数据变化
   * @param {(msg:{type:string,payload:any,rev?:number})=>void} onEvent 有变化时回调
   * @param {(state:'online'|'offline'|'polling')=>void} onStatus 连接状态回调
   */
  function subscribe(onEvent, onStatus) {
    syncHandler = onEvent;
    statusHandler = onStatus || null;
    checkVersion(false);
    if (pollTimer) clearInterval(pollTimer);
    // 兜底轮询：SSE 被代理/休眠打断时也能在 8 秒内同步
    pollTimer = setInterval(() => {
      if (!document.hidden) checkVersion(false);
    }, 8000);

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      checkVersion(false);
      if (!es) connectSSE();
    });
    window.addEventListener('online', () => { checkVersion(false); connectSSE(); });
    connectSSE();
  }

  const sync = {
    status: () => sseStatus,
    checkNow: () => checkVersion(false)
  };

  async function logout() {
    try { await api.post('/api/logout'); } catch (e) { /* ignore */ }
    // 教师在积分管理后台，退出后回到口令登录页
    location.href = location.pathname.indexOf('teacher') >= 0 ? '/adminlogin.html' : '/login.html';
  }

  async function guard(role) {
    try {
      const me = await api.get('/api/me');
      if (me.role !== role) {
        location.href = me.role === 'teacher' ? '/teacher.html'
          : me.role === 'student-access' ? '/board.html' : '/student.html';
        return null;
      }
      return me;
    } catch (e) {
      // 教师端（积分管理后台）只能用口令登录，未登录时跳到口令页
      location.href = role === 'teacher' ? '/adminlogin.html' : '/login.html';
      return null;
    }
  }

  // ------------------------------------------------------------------
  // 字体大小（每台设备独立记忆，随页面切换保持）
  // ------------------------------------------------------------------
  const FS_KEY = 'app.fontScale';
  const FS_MIN = 0.5;
  const FS_MAX = 1.5;
  const FS_STEPS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
  let fsValue = (() => {
    const v = Number(localStorage.getItem(FS_KEY));
    return Number.isFinite(v) && v >= FS_MIN && v <= FS_MAX ? v : 1;
  })();

  function setFontScale(v) {
    fsValue = Math.min(FS_MAX, Math.max(FS_MIN, Math.round(v * 100) / 100));
    try { localStorage.setItem(FS_KEY, String(fsValue)); } catch (e) { /* ignore */ }
    document.body.style.zoom = fsValue === 1 ? '' : String(fsValue);
    const label = document.getElementById('fontCtlVal');
    if (label) label.textContent = Math.round(fsValue * 100) + '%';
  }

  function buildFontCtl() {
    if (document.getElementById('fontCtl')) return;
    const box = document.createElement('div');
    box.id = 'fontCtl';
    box.className = 'font-ctl';
    box.innerHTML =
      '<button type="button" data-fs="-1" title="缩小字号（最小 50%）">A−</button>' +
      '<button type="button" data-fs="0" id="fontCtlVal" title="点击恢复 100%">100%</button>' +
      '<button type="button" data-fs="1" title="放大字号（最大 150%）">A＋</button>';
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const dir = Number(btn.dataset.fs);
      if (dir === 0) return setFontScale(1);
      let idx = FS_STEPS.findIndex((s) => Math.abs(s - fsValue) < 0.001);
      if (idx < 0) idx = FS_STEPS.findIndex((s) => s > fsValue);
      if (idx < 0) idx = FS_STEPS.length - 1;
      setFontScale(FS_STEPS[Math.max(0, Math.min(FS_STEPS.length - 1, idx + dir))]);
    });
    document.body.appendChild(box);
    const label = document.getElementById('fontCtlVal');
    if (label) label.textContent = Math.round(fsValue * 100) + '%';
  }

  function initFontScale() {
    if (document.body) { buildFontCtl(); setFontScale(fsValue); }
    else document.addEventListener('DOMContentLoaded', () => { buildFontCtl(); setFontScale(fsValue); });
  }
  initFontScale();

  window.App = { api, toast, esc, fmtTime, initials, subscribe, logout, guard, sync, setFontScale };
})();
