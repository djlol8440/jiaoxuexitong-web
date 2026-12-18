/*
 * ============================================================================
 *  jx-gateway.js —— 安全网关前端配合层（由 WorkBuddy 维护）
 *
 *  作用：
 *   1. 统一接管 fetch 响应：会话失效(401) / 权限不足(403) 时给出明确提示。
 *   2. 维护服务端下发的数据版本号(revision)，保存时自动带回，
 *      服务端据此做「三向自动合并」，避免多人同时编辑互相覆盖。
 *   3. 提供 jxMergeTip(r)：合并结果提示（不打断操作）。
 *
 *  设计原则：注入式包装，业务代码零改动。删除本文件引用即回到原始行为。
 * ============================================================================
 */
(function () {
  'use strict';
  if (window.__JX_GATEWAY__) return;          // 防重复注入
  window.__JX_GATEWAY__ = true;

  /* ---------- 轻量提示条（不打断操作，自动消失） ---------- */
  function toast(msg, kind) {
    try {
      var box = document.getElementById('__jxToastBox');
      if (!box) {
        box = document.createElement('div');
        box.id = '__jxToastBox';
        box.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);' +
          'z-index:99999;display:flex;flex-direction:column;gap:8px;align-items:center;' +
          'pointer-events:none;max-width:92vw;';
        (document.body || document.documentElement).appendChild(box);
      }
      var bar = document.createElement('div');
      var color = kind === 'warn' ? '#b45309' : (kind === 'error' ? '#b91c1c' : '#1f2937');
      var bg = kind === 'warn' ? '#fffbeb' : (kind === 'error' ? '#fef2f2' : '#f9fafb');
      var bd = kind === 'warn' ? '#fcd34d' : (kind === 'error' ? '#fca5a5' : '#d1d5db');
      bar.style.cssText = 'background:' + bg + ';color:' + color + ';border:1px solid ' + bd +
        ';border-radius:10px;padding:10px 16px;font-size:14px;line-height:1.6;' +
        'box-shadow:0 4px 14px rgba(0,0,0,.10);max-width:520px;white-space:pre-line;';
      bar.textContent = msg;
      bar.setAttribute('role', 'alert');
      box.appendChild(bar);
      setTimeout(function () {
        bar.style.transition = 'opacity .3s';
        bar.style.opacity = '0';
        setTimeout(function () { if (bar.parentNode) bar.parentNode.removeChild(bar); }, 320);
      }, 5200);
    } catch (e) { /* 忽略 */ }
  }
  window.jxToast = toast;

  /* ---------- 同一类消息节流 ---------- */
  var lastShown = {};
  function once(key, msg, kind, gap) {
    var now = Date.now();
    if (lastShown[key] && now - lastShown[key] < (gap || 6000)) return;
    lastShown[key] = now;
    toast(msg, kind);
  }

  /* ---------- 合并结果提示（服务端已自动合并，无需重录） ---------- */
  function mergeTip(r) {
    if (!r) return;
    if (r.degraded) {
      once('mergeD', '保存期间数据已更新，系统已按你的录入保存；若有差异的旧版本已自动留档到「备份」目录。', 'warn');
      return;
    }
    if (!r.merged) return;
    if (r.conflictCount > 0) {
      once('mergeC', '本次保存已与另一位老师同时做的修改自动合并。其中 ' + r.conflictCount +
        ' 处是两人改了同一条记录的同一项，按你的录入为准，另一版本已自动留档到「备份」目录。', 'warn');
    } else {
      once('mergeOk', '本次保存已自动与另一位老师刚才的修改合并，两边录入的内容都保留了。', 'info');
    }
  }
  window.jxMergeTip = mergeTip;

  /* ---------- 会话 / 权限统一处理 ---------- */
  function afterResp(resp) {
    try {
      if (!resp || !resp.status) return resp;
      if (resp.status === 401) {
        once('401', '登录状态已失效，刚才的操作没有保存成功。\n请重新登录后重试。', 'warn');
      } else if (resp.status === 403) {
        resp.clone().json().then(function (j) {
          once('403', (j && j.error) || '当前账号没有执行该操作的权限。', 'error');
        }).catch(function () {
          once('403', '当前账号没有执行该操作的权限。', 'error');
        });
      }
    } catch (e) { /* 忽略 */ }
    return resp;
  }

  /* ---------- 包装 fetch ---------- */
  var _fetch = window.fetch ? window.fetch.bind(window) : null;
  if (_fetch) {
    window.fetch = function (input, init) {
      return _fetch(input, init).then(function (resp) {
        return afterResp(resp);
      });
    };
  }

  /* ---------- revision 缓存 ---------- */
  window.__JXREV = window.__JXREV || { data: {}, common: '', mentor: '' };
})();
